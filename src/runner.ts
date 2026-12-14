import { execFile, spawn } from "node:child_process";
import { existsSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { axiError, errnoCode, usageError } from "./errors.js";

export type CliTool = "expo" | "eas" | "expo-doctor";

export interface RunCliOptions {
    tool: CliTool;
    args: readonly string[];
    cwd: string;
    timeoutMs?: number;
    stdinText?: string;
    /** When true, non-zero exit codes are returned instead of throwing so callers can parse structured output. */
    allowNonZero?: boolean;
}

export interface RunCliResult {
    stdout: string;
    stderr: string;
    exitCode: number;
}

export type CliRunner = (options: RunCliOptions) => Promise<RunCliResult>;
export type LogFetcher = (url: string, timeoutMs: number) => Promise<string>;

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;
const MAX_LOG_BYTES = 8 * 1024 * 1024;

let testRunner: CliRunner | undefined;
let testLogFetcher: LogFetcher | undefined;

export function setRunnerForTests(runner: CliRunner | undefined): void {
    testRunner = runner;
}

export function setLogFetcherForTests(fetcher: LogFetcher | undefined): void {
    testLogFetcher = fetcher;
}

export function isReadOnlyMode(): boolean {
    const raw = process.env["EXPO_AXI_READ_ONLY"];
    if (raw === undefined) {
        return false;
    }
    const normalized = raw.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes";
}

export function refuseInReadOnlyMode(command: string): void {
    if (!isReadOnlyMode()) {
        return;
    }
    throw axiError(`\`${command}\` is disabled in read-only mode (EXPO_AXI_READ_ONLY is set)`, "READ_ONLY", [
        "Unset EXPO_AXI_READ_ONLY to allow mutating commands",
    ]);
}

export function samePath(a: string, b: string): boolean {
    const norm = (path: string): string => {
        try {
            return realpathSync(path);
        } catch {
            return resolve(path);
        }
    };
    const left = norm(a);
    const right = norm(b);
    if (process.platform === "win32") {
        return left.toLowerCase() === right.toLowerCase();
    }
    return left === right;
}

const ENV_BIN: Readonly<Record<CliTool, string>> = {
    expo: "EXPO_AXI_EXPO_BIN",
    eas: "EXPO_AXI_EAS_BIN",
    "expo-doctor": "EXPO_AXI_DOCTOR_BIN",
};

const ALLOWED_BIN_NAMES: Readonly<Record<CliTool, readonly string[]>> = {
    expo: ["expo", "expo.cmd", "expo.exe"],
    eas: ["eas", "eas.cmd", "eas.exe"],
    "expo-doctor": ["expo-doctor", "expo-doctor.cmd", "expo-doctor.exe"],
};

/** Resolve binary path: explicit env override -> local `node_modules/.bin/<tool>` -> bare name on PATH. */
export function resolveToolBinary(tool: CliTool, cwd: string): string {
    const envVar = ENV_BIN[tool];
    const override = process.env[envVar];
    if (override !== undefined && override.trim() !== "") {
        const name = basename(override).toLowerCase();
        if (!ALLOWED_BIN_NAMES[tool].includes(name)) {
            throw usageError(`${envVar} must point to a ${tool} binary, got '${override}'`);
        }
        return override;
    }
    const ext = process.platform === "win32" ? ".cmd" : "";
    const localBin = join(cwd, "node_modules", ".bin", `${tool}${ext}`);
    if (existsSync(localBin)) {
        try {
            if (statSync(localBin).isFile()) {
                return localBin;
            }
        } catch {
            // Fall back to PATH lookup.
        }
    }
    return tool;
}

function childEnv(): NodeJS.ProcessEnv {
    return {
        ...process.env,
        CI: "1",
        EXPO_NO_TELEMETRY: "1",
        EXPO_NO_DOCTOR: "1",
        NO_COLOR: "1",
        FORCE_COLOR: "0",
    };
}

function execFileRunner(options: RunCliOptions): Promise<RunCliResult> {
    const binary = resolveToolBinary(options.tool, options.cwd);
    const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise<RunCliResult>((resolvePromise, rejectPromise) => {
        const child = execFile(
            binary,
            [...options.args],
            {
                cwd: options.cwd,
                env: childEnv(),
                timeout,
                maxBuffer: MAX_BUFFER_BYTES,
                windowsHide: true,
            },
            (error, stdout, stderr) => {
                if (error === null) {
                    resolvePromise({ stdout, stderr, exitCode: 0 });
                    return;
                }
                const code = errnoCode(error);
                if (code === "ENOENT") {
                    rejectPromise(missingCliError(options.tool));
                    return;
                }
                if (error.killed || error.signal === "SIGTERM") {
                    rejectPromise(
                        axiError(`${options.tool} timed out after ${Math.round(timeout / 1000)}s`, "TIMEOUT", [
                            "Retry the command or check network connectivity",
                        ]),
                    );
                    return;
                }
                const exitCode = typeof error.code === "number" ? error.code : 1;
                resolvePromise({ stdout, stderr, exitCode });
            },
        );
        if (options.stdinText !== undefined && child.stdin !== null) {
            child.stdin.write(options.stdinText);
            child.stdin.end();
        }
    });
}

function missingCliError(tool: CliTool): Error {
    if (tool === "eas") {
        return axiError("`eas` CLI was not found on PATH or in local node_modules/.bin", "CLI_NOT_FOUND", [
            "Install it globally with `npm install -g eas-cli` (or set EXPO_AXI_EAS_BIN)",
        ]);
    }
    if (tool === "expo-doctor") {
        return axiError("`expo-doctor` was not found on PATH or in local node_modules/.bin", "CLI_NOT_FOUND", [
            "Install it with `npm install -g expo-doctor` or add it to devDependencies (or set EXPO_AXI_DOCTOR_BIN)",
        ]);
    }
    return axiError("`expo` CLI was not found on PATH or in local node_modules/.bin", "CLI_NOT_FOUND", [
        "Run inside an Expo project with `expo` installed in node_modules (or set EXPO_AXI_EXPO_BIN)",
    ]);
}

const ESC = String.fromCharCode(27);
const ANSI_PATTERN = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");

export function stripAnsi(text: string): string {
    return text.replace(ANSI_PATTERN, "");
}

function classifyCliError(tool: CliTool, result: RunCliResult): Error {
    const combined = stripAnsi(`${result.stderr}\n${result.stdout}`).trim();
    const lower = combined.toLowerCase();

    if (
        lower.includes("not logged in") ||
        lower.includes("authentication failed") ||
        lower.includes("invalid token") ||
        lower.includes("unauthorized") ||
        lower.includes("an expo user account is required")
    ) {
        return axiError("not authenticated with EAS", "AUTH_REQUIRED", [
            "Run `expo-axi auth login` or set EXPO_TOKEN in the environment",
            "Run `expo-axi auth status` to verify the current session",
        ]);
    }
    if (lower.includes("could not find app.json") || lower.includes("not an expo project")) {
        return axiError("no Expo project found in the target directory", "NO_PROJECT", [
            "Run from an Expo project directory or pass --cwd <dir>",
        ]);
    }
    if (lower.includes("not found") || lower.includes("could not find") || lower.includes("404")) {
        const firstLine = firstMeaningfulLine(combined) ?? `${tool} reported resource not found`;
        return axiError(firstLine, "NOT_FOUND");
    }
    if (lower.includes("eas.json") && (lower.includes("missing") || lower.includes("does not exist"))) {
        return axiError("eas.json not found in this project", "NO_EAS_CONFIG", [
            "Ensure eas.json exists in the project directory (or pass --cwd <dir>)",
        ]);
    }
    const summary = firstMeaningfulLine(combined) ?? `${tool} exited with code ${result.exitCode}`;
    return axiError(summary, "CLI_ERROR");
}

function firstMeaningfulLine(text: string): string | undefined {
    const lines = text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith("at ") && !line.startsWith("›"));
    const errorLine = lines.find((line) => /error|failed|invalid|cannot|unable/i.test(line));
    const chosen = errorLine ?? lines[0];
    if (chosen === undefined) {
        return undefined;
    }
    if (chosen.length > 300) {
        return `${chosen.slice(0, 300).trimEnd()}...`;
    }
    return chosen;
}

/** Run an underlying `expo`, `eas`, or `expo-doctor` command safely. */
export async function runCli(options: RunCliOptions): Promise<RunCliResult> {
    const runner = testRunner ?? execFileRunner;
    const result = await runner(options);
    if (result.exitCode !== 0 && !options.allowNonZero) {
        throw classifyCliError(options.tool, result);
    }
    return result;
}

/** Run an underlying CLI command that emits JSON and parse it strictly. */
export async function runCliJson(options: RunCliOptions): Promise<unknown> {
    const result = await runCli(options);
    const cleaned = stripAnsi(result.stdout).trim();
    if (cleaned === "") {
        throw axiError(`${options.tool} returned empty output where JSON was expected`, "PARSE_ERROR");
    }
    try {
        return JSON.parse(cleaned) as unknown;
    } catch {
        // Some Expo/EAS commands prefix warnings before the JSON payload; recover cleanly from the first `{` or `[`.
        const objIndex = cleaned.indexOf("{");
        const arrIndex = cleaned.indexOf("[");
        const candidates = [objIndex, arrIndex].filter((index) => index >= 0).sort((a, b) => a - b);
        for (const index of candidates) {
            try {
                return JSON.parse(cleaned.slice(index)) as unknown;
            } catch {
                // Try next candidate.
            }
        }
        throw axiError(`failed to parse JSON output from ${options.tool}`, "PARSE_ERROR");
    }
}

/** Interactive runner reserved strictly for `auth login` / `auth logout`. */
export function runInteractiveEas(args: readonly string[], cwd: string): Promise<number> {
    const binary = resolveToolBinary("eas", cwd);
    return new Promise<number>((resolvePromise, rejectPromise) => {
        const child = spawn(binary, [...args], {
            cwd,
            stdio: "inherit",
            windowsHide: true,
        });
        child.on("error", (error) => {
            if (errnoCode(error) === "ENOENT") {
                rejectPromise(missingCliError("eas"));
                return;
            }
            rejectPromise(axiError(error.message, "CLI_ERROR"));
        });
        child.on("close", (code) => {
            resolvePromise(code ?? 1);
        });
    });
}

const ALLOWED_LOG_HOSTS = [".expo.dev", ".expo.io", "storage.googleapis.com", ".amazonaws.com"];

function isAllowedLogUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "https:") {
            return false;
        }
        const host = parsed.hostname.toLowerCase();
        return ALLOWED_LOG_HOSTS.some((suffix) =>
            suffix.startsWith(".") ? host.endsWith(suffix) || host === suffix.slice(1) : host === suffix,
        );
    } catch {
        return false;
    }
}

async function defaultLogFetcher(url: string, timeoutMs: number): Promise<string> {
    if (!isAllowedLogUrl(url)) {
        throw axiError(`refusing to fetch log from untrusted URL host: ${url}`, "UNTRUSTED_URL");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
        controller.abort();
    }, timeoutMs);
    try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
            throw axiError(`failed to download build log (HTTP ${response.status})`, "LOG_FETCH_ERROR");
        }
        const text = await response.text();
        if (text.length > MAX_LOG_BYTES) {
            return text.slice(-MAX_LOG_BYTES);
        }
        return text;
    } catch (error) {
        if (error instanceof Error && error.name === "AxiError") {
            throw error;
        }
        throw axiError(
            `failed to download build log: ${error instanceof Error ? error.message : String(error)}`,
            "LOG_FETCH_ERROR",
        );
    } finally {
        clearTimeout(timer);
    }
}

export async function fetchBuildLog(url: string, timeoutMs = 20_000): Promise<string> {
    const fetcher = testLogFetcher ?? defaultLogFetcher;
    return fetcher(url, timeoutMs);
}
