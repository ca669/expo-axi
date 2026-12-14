import {
    bool,
    CWD_FLAG,
    enumFlag,
    expectPositionals,
    FIELDS_FLAG,
    flag,
    FULL_FLAG,
    intFlag,
    LIMIT_FLAG,
    parseArgs,
    parseFieldsFlag,
    requireFlag,
} from "../args.js";
import { axiError, usageError } from "../errors.js";
import { readEasBuildProfile, resolveProjectDir } from "../project.js";
import {
    arr,
    block,
    countLine,
    dig,
    hasLongString,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    shellQuote,
    shortDate,
    str,
    tally,
    truncate,
    truncateDeep,
} from "../render.js";
import { fetchBuildLog, refuseInReadOnlyMode, runCliJson, stripAnsi } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderNoop, renderPreview } from "../write.js";

const PLATFORMS = ["ios", "android", "all"] as const;
const STATUSES = ["new", "in-queue", "in-progress", "pending-cancel", "errored", "finished", "canceled"] as const;
const TERMINAL_STATUSES = new Set(["finished", "errored", "canceled", "FINISHED", "ERRORED", "CANCELED"]);

const BUILD_LIST_FIELDS = [
    "appVersion",
    "appBuildVersion",
    "runtimeVersion",
    "sdkVersion",
    "channel",
    "gitCommitHash",
    "distribution",
    "error",
] as const;

export const BUILD_HELP = `usage: expo-axi build <list|show|logs|create|cancel> [args] [flags]
subcommands[5]:
  list=list recent EAS builds with status counts (--platform, --status, --profile, --limit, --fields, --full)
  show <build-id>=show build details, artifacts, and error summary (--full)
  logs <build-id>=extract build failure phase and error lines from EAS logs (--phase, --tail, --full)
  create=trigger an EAS build (--platform, --profile, --message, --auto-submit, --no-wait, --confirm)
  cancel <build-id>=cancel a running or queued build (idempotent; previews until --confirm)
flags[2]:
  --cwd <dir> (project directory), --json (JSON instead of TOON)
examples[5]:
  expo-axi build list --limit 10
  expo-axi build show <build-id>
  expo-axi build logs <build-id>
  expo-axi build create --platform ios --profile preview
  expo-axi build cancel <build-id> --confirm
`;

function normalizeStatus(raw: string): string {
    return raw.toLowerCase().replace(/_/g, "-");
}

function buildRow(raw: unknown, extraFields: readonly string[]): Json {
    const item = obj(raw);
    const row: Json = {
        id: orDash(item["id"]),
        platform: orDash(str(item["platform"]).toLowerCase()),
        status: orDash(normalizeStatus(str(item["status"]))),
        profile: orDash(item["buildProfile"]),
        created: shortDate(str(item["createdAt"])),
    };
    for (const field of extraFields) {
        if (field === "error") {
            row["error"] = orDash(dig(item, "error", "message"));
        } else {
            row[field] = orDash(item[field]);
        }
    }
    return row;
}

export interface ParsedLogLine {
    phase: string;
    level: string;
    msg: string;
}

/**
 * EAS stores build logs either as newline-delimited JSON (`{ phase, level, msg }`)
 * or plain text. Normalizes both into structured lines.
 */
export function parseBuildLogLines(raw: string, fallbackPhase = "build"): ParsedLogLine[] {
    const result: ParsedLogLine[] = [];
    for (const rawLine of raw.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (trimmed === "") {
            continue;
        }
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            try {
                const parsed = obj(JSON.parse(trimmed));
                const rawMsg = stripAnsi(str(parsed["msg"]));
                const phase = str(parsed["phase"]) || fallbackPhase;
                const level = str(parsed["level"]) || (parsed["err"] !== undefined ? "error" : "info");
                for (const subLine of rawMsg.split(/\r?\n/)) {
                    if (subLine.trim() !== "") {
                        result.push({ phase, level, msg: subLine });
                    }
                }
                continue;
            } catch {
                // Fall through to plain-text parsing.
            }
        }
        result.push({ phase: fallbackPhase, level: "info", msg: stripAnsi(rawLine) });
    }
    return result;
}

const ERROR_LINE_PATTERN =
    /(\berror:|\*\* (?:ARCHIVE|BUILD) FAILED \*\*|^FAILURE:|> Task .+ FAILED|exited with non-zero code|Build failed|Runtime version mismatch|CommandError|SyntaxError|TypeError|ModuleNotFoundError|Could not resolve|Unable to resolve module|FATAL EXCEPTION|ld: symbol\(s\) not found)/i;

const WRAPPER_PHASES = new Set([
    "FAIL_BUILD",
    "ON_BUILD_ERROR_HOOK",
    "ON_BUILD_COMPLETE_HOOK",
    "CLEAN_UP_CREDENTIALS",
    "UPLOAD_BUILD_ARTIFACTS",
]);

function phaseHintFromError(errorMessage: string, phases: readonly string[]): string | undefined {
    const match = /See logs of the (.+?) build phase/i.exec(errorMessage);
    if (match === null) {
        return undefined;
    }
    const normalized = (match[1] ?? "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, "_");
    return phases.find((phase) => phase.toUpperCase() === normalized);
}

export interface ExtractedLogSummary {
    phases: string[];
    selectedPhase: string;
    totalLines: number;
    errorCount: number;
    highlights: string[];
    tailLines: string[];
}

export function extractBuildLogSummary(
    lines: readonly ParsedLogLine[],
    requestedPhase: string | undefined,
    tailCount: number,
    errorHint = "",
): ExtractedLogSummary {
    const phases: string[] = [];
    for (const line of lines) {
        if (!phases.includes(line.phase)) {
            phases.push(line.phase);
        }
    }

    let selectedPhase = requestedPhase;
    if (selectedPhase === undefined && errorHint !== "") {
        selectedPhase = phaseHintFromError(errorHint, phases);
    }
    if (selectedPhase === undefined) {
        const isErrorLine = (line: ParsedLogLine): boolean =>
            line.level.toLowerCase() === "error" || ERROR_LINE_PATTERN.test(line.msg);
        // Prefer the last real build phase with an error over synthetic teardown phases like FAIL_BUILD.
        const substantiveError = [...lines]
            .reverse()
            .find((line) => !WRAPPER_PHASES.has(line.phase.toUpperCase()) && isErrorLine(line));
        const anyError = substantiveError ?? [...lines].reverse().find(isErrorLine);
        selectedPhase = anyError?.phase ?? phases[phases.length - 1] ?? "build";
    }

    const phaseLines = lines.filter((line) => line.phase === selectedPhase);
    const matches = phaseLines
        .filter((line) => line.level.toLowerCase() === "error" || ERROR_LINE_PATTERN.test(line.msg))
        .map((line) => line.msg);

    // Deduplicate adjacent identical error lines and cap highlights for token efficiency.
    const highlights: string[] = [];
    for (const msg of matches) {
        if (highlights[highlights.length - 1] !== msg) {
            highlights.push(msg);
        }
    }

    const tailLines = phaseLines.slice(-tailCount).map((line) => line.msg);
    return {
        phases,
        selectedPhase,
        totalLines: phaseLines.length,
        errorCount: highlights.length,
        highlights: highlights.slice(-25),
        tailLines,
    };
}

async function listBuilds(args: string[]): Promise<string> {
    const command = "expo-axi build list";
    const parsed = parseArgs(
        args,
        [
            { name: "--platform" },
            { name: "--status" },
            { name: "--profile" },
            LIMIT_FLAG,
            FIELDS_FLAG,
            FULL_FLAG,
            CWD_FLAG,
        ],
        command,
    );
    expectPositionals(
        parsed,
        0,
        0,
        `${command} [--platform ios|android|all] [--status ...] [--profile <name>] [--limit <1-50>]`,
    );
    const platform = enumFlag(parsed, "--platform", PLATFORMS);
    const status = enumFlag(parsed, "--status", STATUSES);
    const profile = flag(parsed, "--profile");
    const limit = intFlag(parsed, "--limit", 20, { min: 1, max: 50 });
    const extraFields = parseFieldsFlag(parsed, BUILD_LIST_FIELDS);
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const cliArgs = ["build:list", "--json", "--non-interactive", "--limit", String(limit)];
    if (platform !== undefined) {
        cliArgs.push("--platform", platform);
    }
    if (status !== undefined) {
        cliArgs.push("--status", status);
    }
    if (profile !== undefined) {
        cliArgs.push("--build-profile", profile);
    }

    const raw = await runCliJson({ tool: "eas", args: cliArgs, cwd });
    const items = arr(raw);

    if (items.length === 0) {
        const scope = [
            ...(platform !== undefined ? [`platform=${platform}`] : []),
            ...(status !== undefined ? [`status=${status}`] : []),
            ...(profile !== undefined ? [`profile=${profile}`] : []),
        ].join(", ");
        const detail = scope ? ` matching ${scope}` : "";
        return out(
            block({ builds: `0 builds found${detail}` }),
            helpBlock([
                `Run \`expo-axi build create --platform ios --profile preview${suffix}\` to preview a new build`,
            ]),
        );
    }

    const statuses = items.map((item) => normalizeStatus(str(obj(item)["status"])));
    const rows = full ? items.map((item) => obj(item)) : items.map((item) => buildRow(item, extraFields));
    const help = [`Run \`expo-axi build show <build-id>${suffix}\` for details`];
    if (statuses.includes("errored")) {
        help.push(`Run \`expo-axi build logs <build-id>${suffix}\` to inspect failure logs`);
    }
    if (items.length === limit && limit < 50) {
        help.push(`List reached limit ${limit}; pass --limit 50 for more`);
    }

    return out(
        block({
            count: countLine(rows.length, items.length),
            summary: tally(statuses),
            builds: rows,
        }),
        helpBlock(help),
    );
}

async function showBuild(args: string[]): Promise<string> {
    const command = "expo-axi build show";
    const parsed = parseArgs(args, [FULL_FLAG, CWD_FLAG], command);
    const [buildId] = expectPositionals(parsed, 1, 1, `${command} <build-id> [--full] [--cwd <dir>]`);
    const id = buildId ?? "";
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["build:view", id, "--json"],
        cwd,
    });
    const item = obj(raw);

    if (full) {
        return block({ build: item });
    }

    const status = normalizeStatus(str(item["status"]));
    const errorMessage = str(dig(item, "error", "message"));
    const logFiles = arr(item["logFiles"]).filter((entry): entry is string => typeof entry === "string");

    const detail: Json = {
        id: orDash(item["id"]),
        platform: orDash(str(item["platform"]).toLowerCase()),
        status: orDash(status),
        profile: orDash(item["buildProfile"]),
        distribution: orDash(item["distribution"]),
        app_version: orDash(item["appVersion"]),
        build_number: orDash(item["appBuildVersion"]),
        runtime_version: orDash(item["runtimeVersion"]),
        sdk_version: orDash(item["sdkVersion"]),
        channel: orDash(item["channel"]),
        git_commit: orDash(str(item["gitCommitHash"]).slice(0, 12)),
        created: shortDate(str(item["createdAt"])),
        completed: shortDate(str(item["completedAt"])),
        artifact_url: orDash(dig(item, "artifacts", "buildUrl") ?? dig(item, "artifacts", "applicationArchiveUrl")),
        log_files: logFiles.length,
        ...(errorMessage !== "" ? { error: errorMessage } : {}),
    };

    const truncated = hasLongString(detail);
    const rendered = truncated ? obj(truncateDeep(detail)) : detail;
    const help: string[] = [];
    if (status === "errored" && logFiles.length > 0) {
        help.push(`Run \`expo-axi build logs ${shellQuote(id)}${suffix}\` to extract error lines from the build log`);
    }
    if (status === "in-queue" || status === "in-progress" || status === "new") {
        help.push(`Run \`expo-axi build cancel ${shellQuote(id)}${suffix}\` to preview cancelling this build`);
    }
    if (truncated) {
        help.push(`Run \`expo-axi build show ${shellQuote(id)} --full${suffix}\` for untruncated fields`);
    }

    return out(block({ build: rendered }), helpBlock(help));
}

async function buildLogs(args: string[]): Promise<string> {
    const command = "expo-axi build logs";
    const parsed = parseArgs(args, [{ name: "--phase" }, { name: "--tail" }, FULL_FLAG, CWD_FLAG], command);
    const [buildId] = expectPositionals(
        parsed,
        1,
        1,
        `${command} <build-id> [--phase <name>] [--tail <1-500>] [--full]`,
    );
    const id = buildId ?? "";
    const requestedPhase = flag(parsed, "--phase");
    const tailCount = intFlag(parsed, "--tail", 30, { min: 1, max: 500 });
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["build:view", id, "--json"],
        cwd,
    });
    const item = obj(raw);
    const logFiles = arr(item["logFiles"]).filter((entry): entry is string => typeof entry === "string");
    if (logFiles.length === 0) {
        return block({
            logs: `0 log files available for build ${id} (status: ${orDash(normalizeStatus(str(item["status"])))})`,
        });
    }

    const allLines: ParsedLogLine[] = [];
    for (let i = 0; i < logFiles.length; i++) {
        const url = logFiles[i];
        if (url === undefined) {
            continue;
        }
        const content = await fetchBuildLog(url);
        allLines.push(...parseBuildLogLines(content, `phase-${i + 1}`));
    }

    const errorHint = str(dig(item, "error", "message"));
    const summary = extractBuildLogSummary(allLines, requestedPhase, tailCount, errorHint);
    if (requestedPhase !== undefined && !summary.phases.includes(requestedPhase)) {
        throw axiError(`phase '${requestedPhase}' not found in build ${id} logs`, "NOT_FOUND", [
            `available phases: ${summary.phases.join(", ") || "(none)"}`,
        ]);
    }

    if (full) {
        const phaseLines = allLines
            .filter((line) => line.phase === summary.selectedPhase)
            .map((line) => line.msg)
            .join("\n");
        return block({
            build_id: id,
            phase: summary.selectedPhase,
            total_lines: summary.totalLines,
            log: phaseLines,
        });
    }

    const rawTailText = summary.tailLines.join("\n");
    const truncatedTail = truncate(rawTailText, 3000);
    const help: string[] = [];
    if (summary.totalLines > tailCount || rawTailText.length > 3000) {
        help.push(
            `Run \`expo-axi build logs ${shellQuote(id)} --phase ${shellQuote(summary.selectedPhase)} --full${suffix}\` for all ${summary.totalLines} lines of this phase`,
        );
    }
    if (summary.phases.length > 1) {
        help.push(`Pass \`--phase <name>\` to inspect another phase (${summary.phases.join(", ")})`);
    }

    return out(
        block({
            build_id: id,
            status: orDash(normalizeStatus(str(item["status"]))),
            phases: summary.phases.join(", "),
            selected_phase: summary.selectedPhase,
            total_lines: summary.totalLines,
            error_highlights_count: summary.errorCount,
            ...(summary.highlights.length > 0 ? { error_highlights: summary.highlights } : {}),
            tail: truncatedTail || "(empty log)",
        }),
        helpBlock(help),
    );
}

async function createBuild(args: string[]): Promise<string> {
    const command = "expo-axi build create";
    const parsed = parseArgs(
        args,
        [
            { name: "--platform" },
            { name: "--profile" },
            { name: "--message" },
            { name: "--auto-submit", boolean: true },
            { name: "--no-wait", boolean: true },
            CONFIRM_FLAG,
            CWD_FLAG,
        ],
        command,
    );
    const usage = `${command} --platform ios|android|all [--profile <name>] [--message <text>] [--auto-submit] [--no-wait] [--confirm]`;
    expectPositionals(parsed, 0, 0, usage);
    refuseInReadOnlyMode(command);

    requireFlag(parsed, "--platform", usage);
    const platform = enumFlag(parsed, "--platform", PLATFORMS) ?? "all";
    const profile = flag(parsed, "--profile") ?? "production";
    const message = flag(parsed, "--message");
    const autoSubmit = bool(parsed, "--auto-submit");
    const noWait = bool(parsed, "--no-wait");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);
    const profileConfig = readEasBuildProfile(cwd, profile);

    const pinnedParts = [
        "expo-axi build create",
        `--platform ${platform}`,
        `--profile ${shellQuote(profile)}`,
        ...(message !== undefined ? [`--message ${shellQuote(message)}`] : []),
        ...(autoSubmit ? ["--auto-submit"] : []),
        ...(noWait ? ["--no-wait"] : []),
        "--confirm",
    ];

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "build create",
                directory: cwd,
                platform,
                profile,
                ...(profileConfig !== undefined
                    ? {
                          distribution: orDash(profileConfig["distribution"]),
                          channel: orDash(profileConfig["channel"]),
                      }
                    : { profile_note: "profile not found in local eas.json" }),
                ...(message !== undefined ? { message } : {}),
                auto_submit: autoSubmit,
                wait: !noWait,
                effect: `queues a billed EAS Cloud build for ${platform} using profile '${profile}'${autoSubmit ? " and submits it automatically on success" : ""}`,
            },
            `${pinnedParts.join(" ")}${suffix}`,
        );
    }

    const cliArgs = ["build", "--platform", platform, "--profile", profile, "--non-interactive", "--json"];
    if (message !== undefined) {
        cliArgs.push("--message", message);
    }
    if (autoSubmit) {
        cliArgs.push("--auto-submit");
    }
    if (noWait) {
        cliArgs.push("--no-wait");
    }

    const raw = await runCliJson({
        tool: "eas",
        args: cliArgs,
        cwd,
        timeoutMs: noWait ? 60_000 : 900_000,
    });
    const created = Array.isArray(raw) ? raw.map((item) => buildRow(item, [])) : [buildRow(raw, [])];
    return out(
        block({
            count: created.length,
            builds: created,
        }),
        helpBlock([`Run \`expo-axi build show <build-id>${suffix}\` to check build status`]),
    );
}

async function cancelBuild(args: string[]): Promise<string> {
    const command = "expo-axi build cancel";
    const parsed = parseArgs(args, [CONFIRM_FLAG, CWD_FLAG], command);
    const [buildId] = expectPositionals(parsed, 1, 1, `${command} <build-id> [--confirm] [--cwd <dir>]`);
    const id = buildId ?? "";
    refuseInReadOnlyMode(command);
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["build:view", id, "--json"],
        cwd,
    });
    const item = obj(raw);
    const rawStatus = str(item["status"]);
    const status = normalizeStatus(rawStatus);

    if (TERMINAL_STATUSES.has(rawStatus) || TERMINAL_STATUSES.has(status)) {
        return renderNoop(
            "build",
            { id, platform: orDash(str(item["platform"]).toLowerCase()), status },
            `already ${status}`,
        );
    }

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "build cancel",
                id,
                platform: orDash(str(item["platform"]).toLowerCase()),
                profile: orDash(item["buildProfile"]),
                current_status: orDash(status),
                effect: `cancels active EAS build ${id}`,
            },
            `expo-axi build cancel ${shellQuote(id)} --confirm${suffix}`,
        );
    }

    await runCliJson({
        tool: "eas",
        args: ["build:cancel", id, "--non-interactive", "--json"],
        cwd,
    });
    return block({
        build: {
            id,
            result: "canceled",
        },
    });
}

export async function buildCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("build requires a subcommand: list, show, logs, create, or cancel", [
            "Run `expo-axi build --help`",
        ]);
    }
    const rest = args.slice(1);
    switch (subcommand) {
        case "list":
            return listBuilds(rest);
        case "show":
            return showBuild(rest);
        case "logs":
            return buildLogs(rest);
        case "create":
            return createBuild(rest);
        case "cancel":
            return cancelBuild(rest);
        default:
            throw usageError(`unknown build subcommand '${subcommand}'`, [
                "valid subcommands: list, show, logs, create, cancel",
                "Run `expo-axi build --help`",
            ]);
    }
}
