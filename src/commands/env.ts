import { readFileSync } from "node:fs";
import {
    bool,
    CWD_FLAG,
    enumFlag,
    expectPositionals,
    flag,
    intFlag,
    LIMIT_FLAG,
    parseArgs,
    requireFlag,
} from "../args.js";
import { axiError, errnoText, usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import {
    arr,
    block,
    countLine,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    shellQuote,
    shortDate,
    str,
} from "../render.js";
import { refuseInReadOnlyMode, runCli, stripAnsi } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderNoop, renderPreview } from "../write.js";

const ENVIRONMENTS = ["development", "preview", "production"] as const;
const VISIBILITIES = ["plaintext", "sensitive", "secret"] as const;
const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const ENV_HELP = `usage: expo-axi env <list|set|delete> [args] [flags]
subcommands[3]:
  list=list EAS environment variable metadata (values are NEVER printed)
  set <NAME> --environment <env> (--value-stdin | --value-file <path>) [--visibility plaintext|sensitive|secret] [--confirm]
  delete <NAME> --environment <env> [--confirm]
flags[2]:
  --cwd <dir> (project directory), --json (JSON instead of TOON)
notes:
  Secret safety: \`env list\` exposes only whitelisted metadata (name, environments, visibility, scope, updated) and never prints values.
  \`env set\` refuses --value on the command line; pass the value through stdin (--value-stdin) or a file (--value-file).
examples[3]:
  expo-axi env list --environment production
  printf '%s' "$MY_SECRET" | expo-axi env set API_SECRET --environment production --value-stdin --visibility secret --confirm
  expo-axi env delete OLD_FLAG --environment preview --confirm
`;

interface StdinReader {
    isTTY: boolean;
    read: () => Promise<string>;
}

let testStdin: StdinReader | undefined;

export function setEnvStdinForTests(reader: StdinReader | undefined): void {
    testStdin = reader;
}

async function readStdinValue(): Promise<string> {
    if (testStdin !== undefined) {
        if (testStdin.isTTY) {
            throw usageError("--value-stdin requires piped stdin, not an interactive terminal");
        }
        return testStdin.read();
    }
    if (process.stdin.isTTY) {
        throw usageError("--value-stdin requires piped stdin, not an interactive terminal");
    }
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString("utf-8");
}

function readValueFromFile(path: string): string {
    try {
        return readFileSync(path, "utf-8");
    } catch (error) {
        throw axiError(`cannot read ${path}: ${errnoText(error)}`, "FS_ERROR");
    }
}

export interface EnvVarMetadata {
    id: string;
    name: string;
    environments: string;
    visibility: string;
    scope: string;
    updated: string;
}

/**
 * Parses `eas env:list --format long` key-value blocks strictly into whitelisted metadata.
 * Deliberately ignores every `Value` line so neither secret nor plaintext values are ever surfaced.
 */
export function parseEnvListOutput(raw: string): EnvVarMetadata[] {
    const cleaned = stripAnsi(raw);
    const results: EnvVarMetadata[] = [];
    const seen = new Set<string>();
    let current: Partial<EnvVarMetadata> = {};

    const flush = (): void => {
        if (current.name === undefined || current.name === "") {
            current = {};
            return;
        }
        const dedupeKey = current.id ?? `${current.name}:${current.environments ?? ""}`;
        if (!seen.has(dedupeKey)) {
            seen.add(dedupeKey);
            results.push({
                id: current.id ?? "-",
                name: current.name,
                environments: current.environments ?? "-",
                visibility: (current.visibility ?? "-").toLowerCase(),
                scope: (current.scope ?? "-").toLowerCase(),
                updated: current.updated ?? "-",
            });
        }
        current = {};
    };

    for (const rawLine of cleaned.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line === "" || line.startsWith("———") || line.startsWith("---")) {
            continue;
        }
        if (line.startsWith("Environment:") || line.startsWith("Variables for this")) {
            flush();
            continue;
        }
        const match = /^(ID|Name|Scope|Visibility|Environments|Updated at|Created at)\s{2,}(.+)$/.exec(line);
        if (match === null) {
            continue;
        }
        const field = match[1];
        const val = (match[2] ?? "").trim();
        if (field === "ID") {
            flush();
            current.id = val;
        } else if (field === "Name") {
            if (current.name !== undefined) {
                flush();
            }
            current.name = val;
        } else if (field === "Scope") {
            current.scope = val;
        } else if (field === "Visibility") {
            current.visibility = val;
        } else if (field === "Environments") {
            current.environments = val;
        } else if (field === "Updated at") {
            current.updated = val;
        } else if (field === "Created at" && current.updated === undefined) {
            current.updated = val;
        }
    }
    flush();
    return results;
}

/** Whitelisted metadata projection — NEVER includes `value`. */
function envMetadataRow(entry: EnvVarMetadata): Json {
    return {
        name: entry.name,
        environments: entry.environments,
        visibility: entry.visibility,
        scope: entry.scope,
        updated: entry.updated,
    };
}

async function fetchEnvList(environment: string | undefined, cwd: string): Promise<EnvVarMetadata[]> {
    const cliArgs = ["env:list", "--format", "long"];
    if (environment !== undefined) {
        cliArgs.push("--environment", environment);
    } else {
        for (const env of ENVIRONMENTS) {
            cliArgs.push("--environment", env);
        }
    }
    const result = await runCli({ tool: "eas", args: cliArgs, cwd });
    const stdout = stripAnsi(result.stdout).trim();
    // Support JSON payloads as well if future eas-cli versions add JSON output.
    if (stdout.startsWith("[") || stdout.startsWith("{")) {
        try {
            const parsed: unknown = JSON.parse(stdout);
            const rawItems = Array.isArray(parsed) ? arr(parsed) : arr(obj(parsed)["variables"]);
            return rawItems.map((entry) => {
                const item = obj(entry);
                const envs = arr(item["environments"])
                    .map((env) => str(env))
                    .filter(Boolean);
                return {
                    id: orDash(item["id"]),
                    name: orDash(item["name"]),
                    environments: envs.length > 0 ? envs.join(", ") : orDash(item["environment"]),
                    visibility: orDash(str(item["visibility"]).toLowerCase()),
                    scope: orDash(str(item["scope"]).toLowerCase()),
                    updated: shortDate(str(item["updatedAt"] ?? item["createdAt"])),
                };
            });
        } catch {
            // Fall through to text parser.
        }
    }
    return parseEnvListOutput(result.stdout);
}

async function listEnv(args: string[]): Promise<string> {
    const command = "expo-axi env list";
    const parsed = parseArgs(args, [{ name: "--environment" }, LIMIT_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--environment development|preview|production] [--limit <1-100>]`);
    const environment = enumFlag(parsed, "--environment", ENVIRONMENTS);
    const limit = intFlag(parsed, "--limit", 50, { min: 1, max: 100 });
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const items = await fetchEnvList(environment, cwd);
    if (items.length === 0) {
        const scope = environment !== undefined ? ` in environment '${environment}'` : "";
        return out(
            block({ env: `0 environment variables found${scope}` }),
            helpBlock([
                `Run \`expo-axi env set <NAME> --environment ${environment ?? "production"} --value-stdin${suffix}\` to preview adding one`,
            ]),
        );
    }

    const shown = items.slice(0, limit).map((item) => envMetadataRow(item));
    return out(
        block({
            count: countLine(shown.length, items.length),
            note: "metadata only; values are never printed",
            variables: shown,
        }),
        shown.length < items.length
            ? helpBlock([`Run \`expo-axi env list --limit 100${suffix}\` for all ${items.length} variables`])
            : undefined,
    );
}

async function setEnv(args: string[]): Promise<string> {
    const command = "expo-axi env set";
    const parsed = parseArgs(
        args,
        [
            { name: "--environment" },
            { name: "--visibility" },
            { name: "--value-stdin", boolean: true },
            { name: "--value-file" },
            CONFIRM_FLAG,
            CWD_FLAG,
        ],
        command,
    );
    const usage = `${command} <NAME> --environment development|preview|production (--value-stdin | --value-file <path>) [--visibility plaintext|sensitive|secret] [--confirm]`;
    const [rawName] = expectPositionals(parsed, 1, 1, usage);
    const name = rawName ?? "";
    if (!VALID_ENV_NAME.test(name)) {
        throw usageError(`invalid environment variable name '${name}' (must match [A-Za-z_][A-Za-z0-9_]*)`);
    }
    refuseInReadOnlyMode(command);

    requireFlag(parsed, "--environment", usage);
    const environment = enumFlag(parsed, "--environment", ENVIRONMENTS) ?? "production";
    const visibility = enumFlag(parsed, "--visibility", VISIBILITIES, "sensitive") ?? "sensitive";
    const fromStdin = bool(parsed, "--value-stdin");
    const valueFile = flag(parsed, "--value-file");
    if ((fromStdin && valueFile !== undefined) || (!fromStdin && valueFile === undefined)) {
        throw usageError("specify exactly one of --value-stdin or --value-file <path>", [`usage: ${usage}`]);
    }
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const pinned = [
        `expo-axi env set ${shellQuote(name)}`,
        `--environment ${environment}`,
        `--visibility ${visibility}`,
        fromStdin ? "--value-stdin" : `--value-file ${shellQuote(valueFile ?? "")}`,
        "--confirm",
    ].join(" ");

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "env set",
                name,
                environment,
                visibility,
                value_source: fromStdin ? "stdin" : (valueFile ?? ""),
                effect: `creates or updates EAS variable '${name}' in '${environment}' (value is never printed)`,
            },
            `${pinned}${suffix}`,
        );
    }

    const rawValue = fromStdin ? await readStdinValue() : readValueFromFile(valueFile ?? "");
    const value = rawValue.replace(/\r?\n$/, "");
    if (value === "") {
        throw usageError("secret value is empty; refusing to set an empty value");
    }

    await runCli({
        tool: "eas",
        args: [
            "env:create",
            "--name",
            name,
            "--environment",
            environment,
            "--visibility",
            visibility,
            "--value",
            value,
            "--force",
            "--non-interactive",
        ],
        cwd,
    });

    return block({
        env: {
            name,
            environment,
            visibility,
            value_length: value.length,
            result: "set",
        },
    });
}

async function deleteEnv(args: string[]): Promise<string> {
    const command = "expo-axi env delete";
    const parsed = parseArgs(args, [{ name: "--environment" }, CONFIRM_FLAG, CWD_FLAG], command);
    const usage = `${command} <NAME> --environment development|preview|production [--confirm]`;
    const [rawName] = expectPositionals(parsed, 1, 1, usage);
    const name = rawName ?? "";
    refuseInReadOnlyMode(command);

    requireFlag(parsed, "--environment", usage);
    const environment = enumFlag(parsed, "--environment", ENVIRONMENTS) ?? "production";
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const existing = await fetchEnvList(environment, cwd);
    const found = existing.some((entry) => entry.name === name);
    if (!found) {
        return renderNoop("env", { name, environment }, "does not exist");
    }

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "env delete",
                name,
                environment,
                effect: `deletes EAS environment variable '${name}' from '${environment}'`,
            },
            `expo-axi env delete ${shellQuote(name)} --environment ${environment} --confirm${suffix}`,
        );
    }

    await runCli({
        tool: "eas",
        args: ["env:delete", "--variable-name", name, "--variable-environment", environment, "--non-interactive"],
        cwd,
    });

    return block({
        env: {
            name,
            environment,
            result: "deleted",
        },
    });
}

export async function envCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("env requires a subcommand: list, set, or delete", ["Run `expo-axi env --help`"]);
    }
    const rest = args.slice(1);
    switch (subcommand) {
        case "list":
            return listEnv(rest);
        case "set":
            return setEnv(rest);
        case "delete":
            return deleteEnv(rest);
        default:
            throw usageError(`unknown env subcommand '${subcommand}'`, [
                "valid subcommands: list, set, delete",
                "Run `expo-axi env --help`",
            ]);
    }
}
