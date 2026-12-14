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
import { usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import {
    arr,
    block,
    countLine,
    hasLongString,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    shellQuote,
    shortDate,
    str,
    truncate,
    truncateDeep,
} from "../render.js";
import { refuseInReadOnlyMode, runCliJson } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderPreview } from "../write.js";

const PLATFORMS = ["ios", "android", "all"] as const;
const UPDATE_LIST_FIELDS = ["gitCommitHash", "isRollBackToEmbedded", "branch"] as const;

export const UPDATE_HELP = `usage: expo-axi update <list|show|publish> [args] [flags]
subcommands[3]:
  list=list published EAS OTA update groups (--branch, --limit, --fields, --full)
  show <group-id>=show details of an update group (--full)
  publish=publish an OTA update to a branch (--branch, --message, --platform, --confirm)
flags[2]:
  --cwd <dir> (project directory), --json (JSON instead of TOON)
notes:
  \`update publish\` checks which channels currently point to the target branch so the preview shows live user impact before --confirm.
examples[3]:
  expo-axi update list --branch production --limit 10
  expo-axi update show <group-id>
  expo-axi update publish --branch preview --message "Fix login layout"
`;

function updateRow(raw: unknown, extraFields: readonly string[]): Json {
    const item = obj(raw);
    const row: Json = {
        group: orDash(item["group"] ?? item["id"]),
        branch: orDash(item["branch"]),
        runtime_version: orDash(item["runtimeVersion"]),
        platforms: orDash(item["platforms"] ?? item["platform"]),
        message: truncate(orDash(item["message"]), 80),
    };
    for (const field of extraFields) {
        row[field] = orDash(item[field]);
    }
    return row;
}

/** Extract update groups from `eas update:list --json`, supporting both `{ currentPage }` and raw array shapes. */
function extractUpdateItems(raw: unknown): unknown[] {
    if (Array.isArray(raw)) {
        return raw;
    }
    const record = obj(raw);
    if (Array.isArray(record["currentPage"])) {
        return record["currentPage"];
    }
    if (Array.isArray(record["updates"])) {
        return record["updates"];
    }
    return [];
}

/** Look up which channels currently route traffic to `branchName` (best-effort for safer publish previews). */
async function channelsPointingToBranch(branchName: string, cwd: string): Promise<string[]> {
    try {
        const raw = await runCliJson({
            tool: "eas",
            args: ["channel:list", "--json", "--non-interactive", "--limit", "25"],
            cwd,
            timeoutMs: 15_000,
        });
        const record = obj(raw);
        const channels = Array.isArray(raw) ? raw : arr(record["currentPage"]);
        const matched: string[] = [];
        for (const entry of channels) {
            const channel = obj(entry);
            const name = str(channel["name"]);
            const branches = arr(channel["updateBranches"] ?? channel["branches"]).map((b) => str(obj(b)["name"]));
            const mapping = str(channel["branchMapping"]);
            if (branches.includes(branchName) || mapping.includes(branchName)) {
                matched.push(name);
            }
        }
        return matched.filter(Boolean);
    } catch {
        return [];
    }
}

async function listUpdates(args: string[]): Promise<string> {
    const command = "expo-axi update list";
    const parsed = parseArgs(args, [{ name: "--branch" }, LIMIT_FLAG, FIELDS_FLAG, FULL_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--branch <name>] [--limit <1-50>] [--fields <a,b>] [--full]`);
    const branch = flag(parsed, "--branch");
    const limit = intFlag(parsed, "--limit", 20, { min: 1, max: 50 });
    const extraFields = parseFieldsFlag(parsed, UPDATE_LIST_FIELDS);
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const cliArgs = ["update:list", "--json", "--non-interactive", "--limit", String(limit)];
    if (branch !== undefined) {
        cliArgs.push("--branch", branch);
    } else {
        cliArgs.push("--all");
    }

    const raw = await runCliJson({ tool: "eas", args: cliArgs, cwd });
    const items = extractUpdateItems(raw);

    if (items.length === 0) {
        const scope = branch !== undefined ? ` on branch '${branch}'` : "";
        return out(
            block({ updates: `0 update groups found${scope}` }),
            helpBlock([`Run \`expo-axi branch list${suffix}\` to inspect available EAS branches`]),
        );
    }

    const rows = full ? items.map((item) => obj(item)) : items.map((item) => updateRow(item, extraFields));
    const help = [`Run \`expo-axi update show <group-id>${suffix}\` for full update details`];
    if (items.length === limit && limit < 50) {
        help.push(`List reached limit ${limit}; pass --limit 50 for more`);
    }

    return out(
        block({
            count: countLine(rows.length, items.length),
            ...(branch !== undefined ? { branch } : {}),
            updates: rows,
        }),
        helpBlock(help),
    );
}

async function showUpdate(args: string[]): Promise<string> {
    const command = "expo-axi update show";
    const parsed = parseArgs(args, [FULL_FLAG, CWD_FLAG], command);
    const [groupId] = expectPositionals(parsed, 1, 1, `${command} <group-id> [--full] [--cwd <dir>]`);
    const id = groupId ?? "";
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["update:view", id, "--json"],
        cwd,
    });

    if (full) {
        return block({ update: Array.isArray(raw) ? raw.map((item) => obj(item)) : obj(raw) });
    }

    const entries = Array.isArray(raw) ? raw.map((item) => obj(item)) : [obj(raw)];
    const first = entries[0] ?? {};
    const detail: Json = {
        group: orDash(first["group"] ?? id),
        branch: orDash(first["branch"]),
        runtime_version: orDash(first["runtimeVersion"]),
        message: orDash(first["message"]),
        git_commit: orDash(str(first["gitCommitHash"]).slice(0, 12)),
        created: shortDate(str(first["createdAt"])),
        platforms: entries.map((entry) => orDash(entry["platform"])).join(", "),
        updates_in_group: entries.length,
    };

    const truncated = hasLongString(detail);
    const rendered = truncated ? obj(truncateDeep(detail)) : detail;
    return out(
        block({ update: rendered }),
        truncated
            ? helpBlock([`Run \`expo-axi update show ${shellQuote(id)} --full${suffix}\` for full output`])
            : undefined,
    );
}

async function publishUpdate(args: string[]): Promise<string> {
    const command = "expo-axi update publish";
    const parsed = parseArgs(
        args,
        [{ name: "--branch" }, { name: "--message" }, { name: "--platform" }, CONFIRM_FLAG, CWD_FLAG],
        command,
    );
    const usage = `${command} --branch <name> --message <text> [--platform ios|android|all] [--confirm]`;
    expectPositionals(parsed, 0, 0, usage);
    refuseInReadOnlyMode(command);

    const branch = requireFlag(parsed, "--branch", usage);
    const message = requireFlag(parsed, "--message", usage);
    const platform = enumFlag(parsed, "--platform", PLATFORMS, "all") ?? "all";
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const pinnedCommand = [
        "expo-axi update publish",
        `--branch ${shellQuote(branch)}`,
        `--message ${shellQuote(message)}`,
        ...(platform !== "all" ? [`--platform ${platform}`] : []),
        "--confirm",
    ].join(" ");

    if (!bool(parsed, "--confirm")) {
        const impactedChannels = await channelsPointingToBranch(branch, cwd);
        const channelNote =
            impactedChannels.length > 0 ? impactedChannels.join(", ") : "none detected (or channels unavailable)";
        return renderPreview(
            {
                action: "update publish",
                directory: cwd,
                branch,
                platform,
                message,
                impacted_channels: channelNote,
                effect: `publishes a live OTA JavaScript/assets update to branch '${branch}' for ${platform}`,
            },
            `${pinnedCommand}${suffix}`,
        );
    }

    const cliArgs = [
        "update",
        "--branch",
        branch,
        "--message",
        message,
        "--platform",
        platform,
        "--non-interactive",
        "--json",
    ];
    const raw = await runCliJson({
        tool: "eas",
        args: cliArgs,
        cwd,
        timeoutMs: 300_000,
    });
    const published = Array.isArray(raw) ? raw.map((item) => updateRow(item, [])) : [updateRow(raw, [])];
    return out(
        block({
            count: published.length,
            updates: published,
        }),
        helpBlock([`Run \`expo-axi update list --branch ${shellQuote(branch)}${suffix}\` to verify published updates`]),
    );
}

export async function updateCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("update requires a subcommand: list, show, or publish", ["Run `expo-axi update --help`"]);
    }
    const rest = args.slice(1);
    switch (subcommand) {
        case "list":
            return listUpdates(rest);
        case "show":
            return showUpdate(rest);
        case "publish":
            return publishUpdate(rest);
        default:
            throw usageError(`unknown update subcommand '${subcommand}'`, [
                "valid subcommands: list, show, publish",
                "Run `expo-axi update --help`",
            ]);
    }
}
