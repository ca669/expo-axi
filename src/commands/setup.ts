import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import {
    detectInstallMethod,
    extractNpmShimScriptPath,
    installSessionStartHooks,
    type PortableHookCommandContext,
    resolvePortableHookCommand,
    type SessionStartHookStatus,
    sessionStartHookStatus,
    shouldInstallHooksForNodeAxiExecPath,
    uninstallSessionStartHooks,
} from "axi-sdk-js";
import { bool, expectPositionals, parseArgs } from "../args.js";
import { axiError, errnoText, usageError } from "../errors.js";
import { block, helpBlock, type Json, out } from "../render.js";
import { refuseInReadOnlyMode, samePath } from "../runner.js";
import { CONFIRM_FLAG } from "../write.js";

const MARKER = "expo-axi";
const HOOK_TIMEOUT_SECONDS = 20;
const REMOVE_FLAG = { name: "--remove", boolean: true } as const;
const PLUGIN_MARKER = `axi-sdk-js managed opencode plugin: ${MARKER}`;
const UNMANAGED_PLUGIN_MESSAGE = /refusing to (overwrite|remove) unmanaged OpenCode plugin/;
const ABSOLUTE_PATH_WARNING =
    "the hook command is an absolute path on this machine; committed files will not work for teammates (install expo-axi globally so PATH finds it)";

export const SETUP_HELP = `usage: expo-axi setup hooks [--remove] [--confirm]
subcommands[1]:
  hooks=install (or with --remove take out) a SessionStart hook for Claude Code, Codex and OpenCode in the current directory
flags[2]:
  --remove (remove the hook), --confirm (write the files; preview without it)
notes:
  Opt-in. Without --confirm it only previews the files it would modify and the command the hook would run.
  Project scope: <dir>/.claude/settings.json, <dir>/.codex/hooks.json and <dir>/.opencode/plugins/axi-expo-axi.js; install also sets [features].hooks = true in ~/.codex/config.toml.
  Refused in the home directory, from a temporary npx copy, and in read-only mode.
examples[3]:
  expo-axi setup hooks
  expo-axi setup hooks --confirm
  expo-axi setup hooks --remove --confirm
`;

interface SetupSeams {
    homeDir?: string;
    execPath?: string;
    projectDir?: string;
}

let seams: SetupSeams = {};

export function setSetupSeamsForTests(value: SetupSeams | undefined): void {
    seams = value ?? {};
}

interface Target {
    projectDir: string;
    homeDir: string;
    execPath: string;
    command: string;
}

function isEphemeralPathEntry(entry: string): boolean {
    const normalized = entry.replaceAll("\\", "/").replace(/\/+$/, "");
    return normalized.includes("/_npx/") || normalized.endsWith("node_modules/.bin");
}

function pathContext(): PortableHookCommandContext {
    const rawPath = process.env["PATH"] ?? process.env["Path"] ?? "";
    return {
        pathEntries: rawPath
            .split(delimiter)
            .filter(Boolean)
            .filter((entry) => !isEphemeralPathEntry(entry)),
        pathExtensions:
            process.platform === "win32" ? ["", ...(process.env["PATHEXT"] ?? ".COM;.EXE;.BAT;.CMD").split(";")] : [""],
        resolveRealPath: (path) => {
            try {
                if (statSync(path).isFile()) {
                    return realpathSync(path);
                }
                return undefined;
            } catch {
                return undefined;
            }
        },
        resolveShimTarget: (shimPath) => {
            try {
                const relative = extractNpmShimScriptPath(readFileSync(shimPath, "utf-8"));
                if (relative === undefined) {
                    return undefined;
                }
                return realpathSync(resolve(dirname(shimPath), relative));
            } catch {
                return undefined;
            }
        },
    };
}

function currentExecPath(): string {
    const raw = seams.execPath ?? process.argv[1] ?? "";
    try {
        return realpathSync(raw);
    } catch {
        return resolve(raw);
    }
}

function resolveTarget(): Target {
    const execPath = currentExecPath();
    return {
        projectDir: resolve(seams.projectDir ?? process.cwd()),
        homeDir: seams.homeDir ?? homedir(),
        execPath,
        command: resolvePortableHookCommand(execPath, [MARKER], MARKER, pathContext()),
    };
}

function binaryNames(t: Target): string[] {
    if (t.command === MARKER) {
        return [MARKER];
    }
    return [];
}

interface Refusal {
    kind: "npx" | "policy";
    text: string;
}

function installRefusal(t: Target): Refusal | undefined {
    if (detectInstallMethod({ entry: t.execPath }).kind === "npx") {
        return { kind: "npx", text: "setup hooks needs an installed expo-axi (npx copies are temporary)" };
    }
    const accepted = shouldInstallHooksForNodeAxiExecPath(t.execPath, {
        marker: MARKER,
        binaryNames: binaryNames(t),
        distEntrypoints: [`dist/bin/${MARKER}.js`],
    });
    if (accepted) {
        return undefined;
    }
    return { kind: "policy", text: `${t.execPath} is not an expo-axi executable that hooks can point to` };
}

function warningsOf(t: Target, remove: boolean): string[] {
    if (remove) {
        return [];
    }
    const refusal = installRefusal(t);
    return [...(refusal === undefined ? [] : [refusal.text]), ...(t.command === MARKER ? [] : [ABSOLUTE_PATH_WARNING])];
}

function warningFields(warnings: readonly string[]): Json {
    if (warnings.length === 0) {
        return {};
    }
    if (warnings.length === 1) {
        return { warning: warnings[0] };
    }
    return { warnings };
}

function getStatus(t: Target): SessionStartHookStatus {
    return sessionStartHookStatus({ scope: "project", projectDir: t.projectDir, homeDir: t.homeDir, marker: MARKER });
}

type Text = { text: string } | { error: string } | undefined;

function readText(path: string): Text {
    if (!existsSync(path)) {
        return undefined;
    }
    try {
        return { text: readFileSync(path, "utf-8") };
    } catch (error) {
        return { error: errnoText(error) };
    }
}

function notJsonObject(text: string): string | undefined {
    let value: unknown;
    try {
        value = JSON.parse(text);
    } catch {
        return "invalid JSON";
    }
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        return undefined;
    }
    return "not a JSON object";
}

function isUnmanagedPlugin(path: string): boolean {
    const content = readText(path);
    return content !== undefined && "text" in content && !content.text.includes(PLUGIN_MARKER);
}

type Phase = "preview" | "after";

function hookFileState(path: string, installed: boolean, phase: Phase, remove: boolean): string {
    const content = readText(path);
    if (content !== undefined && "error" in content) {
        return `unreadable (${content.error})`;
    }
    const problem = content === undefined ? undefined : notJsonObject(content.text);
    if (problem !== undefined) {
        if (phase === "preview") {
            return `${problem} (${remove ? "remove" : "install"} will fail)`;
        }
        return problem;
    }
    if (installed) {
        return "installed";
    }
    return "not installed";
}

function fileStates(s: SessionStartHookStatus, phase: Phase, remove: boolean): { file: string; state: string }[] {
    const pluginState = (): string => {
        if (isUnmanagedPlugin(s.opencode.path)) {
            return phase === "preview" ? "unmanaged file (skipped)" : "skipped (unmanaged file)";
        }
        const content = readText(s.opencode.path);
        if (content !== undefined && "error" in content) {
            return `unreadable (${content.error})`;
        }
        return s.opencode.installed ? "installed" : "not installed";
    };
    const toml = readText(s.codex.userFeaturePath);
    let tomlState = "hooks feature off";
    if (toml !== undefined && "error" in toml) {
        tomlState = `unreadable (${toml.error})`;
    } else if (s.codex.userFeatureEnabled) {
        tomlState = "hooks feature on";
    }
    return [
        { file: s.claude.path, state: hookFileState(s.claude.path, s.claude.installed, phase, remove) },
        { file: s.codex.path, state: hookFileState(s.codex.path, s.codex.installed, phase, remove) },
        { file: s.opencode.path, state: pluginState() },
        { file: s.codex.userFeaturePath, state: tomlState },
    ];
}

function managedIntegrations(s: SessionStartHookStatus): { path: string; installed: boolean }[] {
    if (isUnmanagedPlugin(s.opencode.path)) {
        return [s.claude, s.codex];
    }
    return [s.claude, s.codex, s.opencode];
}

function nearestExisting(path: string): string {
    let current = path;
    while (!existsSync(current)) {
        const parent = dirname(current);
        if (parent === current) {
            break;
        }
        current = parent;
    }
    return current;
}

function canAccess(path: string, mode: number): boolean {
    try {
        accessSync(path, mode);
        return true;
    } catch {
        return false;
    }
}

function stopSetup(message: string): never {
    throw axiError(`${message}; nothing was written`, "SETUP_ERROR", [
        "Fix the file or its permissions, then run the command again",
    ]);
}

function preflight(s: SessionStartHookStatus, remove: boolean): void {
    const hookFiles = [s.claude.path, s.codex.path];
    const pluginSkipped = isUnmanagedPlugin(s.opencode.path);
    const paths = [...hookFiles, s.opencode.path, ...(remove ? [] : [s.codex.userFeaturePath])];
    for (const path of paths) {
        const content = readText(path);
        if (content !== undefined && "error" in content) {
            stopSetup(`cannot read ${path}: ${content.error}`);
        }
        const text = content?.text;
        const problem = text !== undefined && hookFiles.includes(path) ? notJsonObject(text) : undefined;
        if (problem !== undefined) {
            stopSetup(`${path} is not a JSON object (${problem})`);
        }
    }
    const written = [
        ...hookFiles,
        ...(pluginSkipped ? [] : [s.opencode.path]),
        ...(remove ? [] : [s.codex.userFeaturePath]),
    ];
    for (const path of written) {
        if (remove && !existsSync(path)) {
            continue;
        }
        const writable = existsSync(path)
            ? canAccess(path, constants.W_OK) &&
              (!(remove && path === s.opencode.path) || canAccess(dirname(path), constants.W_OK | constants.X_OK))
            : canAccess(nearestExisting(path), constants.W_OK | constants.X_OK);
        if (!writable) {
            stopSetup(`cannot write ${path}: permission denied`);
        }
    }
}

function snapshot(s: SessionStartHookStatus, remove: boolean): (string | undefined)[] {
    const paths = [s.claude.path, s.codex.path, s.opencode.path, ...(remove ? [] : [s.codex.userFeaturePath])];
    return paths.map((path) => {
        const content = readText(path);
        if (content !== undefined && "text" in content) {
            return content.text;
        }
        return undefined;
    });
}

function previewOutput(t: Target, remove: boolean): string {
    const before = getStatus(t);
    const action = remove ? "remove" : "install";
    const agents = isUnmanagedPlugin(before.opencode.path)
        ? "Claude Code and Codex"
        : "Claude Code, Codex and OpenCode";
    const effect = remove
        ? `${agents} sessions started in ${t.projectDir} stop running \`${t.command}\``
        : `every ${agents} session started in ${t.projectDir} runs \`${t.command}\` (the live Expo/EAS overview) as ambient context`;
    return out(
        block({
            preview: {
                action,
                directory: t.projectDir,
                ...(remove ? {} : { command: t.command }),
                files: fileStates(before, "preview", remove),
                effect,
                ...warningFields(warningsOf(t, remove)),
                result: "NOT executed - add --confirm",
            },
        }),
        helpBlock([`Run \`expo-axi setup hooks${remove ? " --remove" : ""} --confirm\` to execute`]),
    );
}

function executeSetup(t: Target, remove: boolean): string {
    if (!remove) {
        const refusal = installRefusal(t);
        if (refusal !== undefined) {
            throw axiError(`expo-axi could not install the hook: ${refusal.text}`, "SETUP_ERROR", [
                "Run `npm install -g expo-axi`, then `expo-axi setup hooks --confirm`",
            ]);
        }
    }
    const before = getStatus(t);
    preflight(before, remove);
    const contentBefore = snapshot(before, remove);
    const messages: string[] = [];
    const options = {
        scope: "project",
        projectDir: t.projectDir,
        homeDir: t.homeDir,
        marker: MARKER,
        execPath: t.execPath,
        onError: (message: string) => {
            messages.push(message);
        },
    } as const;

    if (remove) {
        uninstallSessionStartHooks(options);
    } else {
        installSessionStartHooks({
            ...options,
            binaryNames: binaryNames(t),
            distEntrypoints: [`dist/bin/${MARKER}.js`],
            timeoutSeconds: HOOK_TIMEOUT_SECONDS,
        });
    }

    const after = getStatus(t);
    const realErrors = messages.filter((message) => !UNMANAGED_PLUGIN_MESSAGE.test(message));
    const failing = managedIntegrations(after)
        .filter((integration) => integration.installed === remove)
        .map((integration) => integration.path);

    if (failing.length > 0 || realErrors.length > 0) {
        const detail = realErrors.length > 0 ? `: ${realErrors.join("; ")}` : "";
        throw axiError(
            `expo-axi could not ${remove ? "remove" : "install"} the hook for every integration (${failing.join(", ")})${detail}`,
            "SETUP_ERROR",
            ["Fix the problem above and run the command again"],
        );
    }

    const unchanged = JSON.stringify(contentBefore) === JSON.stringify(snapshot(after, remove));
    const noop = unchanged && managedIntegrations(before).every((integration) => integration.installed !== remove);
    let result = "installed";
    if (remove) {
        result = noop ? "nothing to remove (no-op)" : "removed";
    } else if (noop) {
        result = "already installed (no-op)";
    }

    return out(
        block({
            hooks: {
                action: remove ? "remove" : "install",
                directory: t.projectDir,
                ...(remove ? {} : { command: t.command }),
                files: fileStates(after, "after", remove),
                ...warningFields(warningsOf(t, remove)),
                result,
            },
        }),
        helpBlock(
            remove
                ? [`Run \`expo-axi setup hooks --confirm\` to install it again in ${t.projectDir}`]
                : [
                      `Restart the agent session in ${t.projectDir} to load the expo-axi overview at startup`,
                      "Run `expo-axi setup hooks --remove` to take it out again",
                  ],
        ),
    );
}

export function setupCommand(args: string[]): Promise<string> {
    const command = "expo-axi setup hooks";
    const parsed = parseArgs(args, [REMOVE_FLAG, CONFIRM_FLAG], command);
    const [subcommand] = expectPositionals(parsed, 1, 1, `${command} [--remove] [--confirm]`);
    if (subcommand !== "hooks") {
        throw usageError(`unknown setup subcommand '${subcommand ?? ""}'`, [
            `usage: ${command} [--remove] [--confirm]`,
            "Run `expo-axi setup --help`",
        ]);
    }
    refuseInReadOnlyMode(command);
    const remove = bool(parsed, "--remove");
    const t = resolveTarget();
    if (samePath(t.homeDir, t.projectDir)) {
        throw usageError(
            "setup hooks installs per project; run it inside a repository directory, not your home directory",
            ["Run it from an Expo repository: `cd <repo> && expo-axi setup hooks`"],
        );
    }
    if (bool(parsed, "--confirm")) {
        return Promise.resolve(executeSetup(t, remove));
    }
    return Promise.resolve(previewOutput(t, remove));
}
