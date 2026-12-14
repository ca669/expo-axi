import {
    bool,
    CWD_FLAG,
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
import { arr, block, countLine, helpBlock, type Json, obj, orDash, out, shellQuote, str } from "../render.js";
import { refuseInReadOnlyMode, runCliJson } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderNoop, renderPreview } from "../write.js";

const CHANNEL_LIST_FIELDS = ["id", "branchMapping"] as const;

export const CHANNEL_HELP = `usage: expo-axi channel <list|show|point> [args] [flags]
subcommands[3]:
  list=list EAS update channels and their mapped branches (--limit, --fields, --full)
  show <channel>=show channel details and branch mapping (--full)
  point <channel> --branch <branch>=point a channel to a branch (idempotent; previews until --confirm)
flags[2]:
  --cwd <dir> (project directory), --json (JSON instead of TOON)
examples[3]:
  expo-axi channel list
  expo-axi channel show production
  expo-axi channel point production --branch release-1.2 --confirm
`;

function branchNames(channel: Json): string[] {
    return arr(channel["updateBranches"] ?? channel["branches"])
        .map((entry) => str(obj(entry)["name"]))
        .filter(Boolean);
}

function branchSummary(channel: Json): string {
    const branches = branchNames(channel);
    if (branches.length > 0) {
        return branches.join(", ");
    }
    return orDash(channel["branchMapping"]);
}

function channelRow(raw: unknown, extraFields: readonly string[]): Json {
    const item = obj(raw);
    const row: Json = {
        name: orDash(item["name"]),
        branches: branchSummary(item),
        id: orDash(item["id"]),
    };
    for (const field of extraFields) {
        row[field] = orDash(item[field]);
    }
    return row;
}

function extractChannels(raw: unknown): unknown[] {
    if (Array.isArray(raw)) {
        return raw;
    }
    const record = obj(raw);
    if (Array.isArray(record["currentPage"])) {
        return record["currentPage"];
    }
    return [];
}

async function listChannels(args: string[]): Promise<string> {
    const command = "expo-axi channel list";
    const parsed = parseArgs(args, [LIMIT_FLAG, FIELDS_FLAG, FULL_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--limit <1-25>] [--fields <a,b>] [--full]`);
    const limit = intFlag(parsed, "--limit", 25, { min: 1, max: 25 });
    const extraFields = parseFieldsFlag(parsed, CHANNEL_LIST_FIELDS);
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["channel:list", "--json", "--non-interactive", "--limit", String(limit)],
        cwd,
    });
    const items = extractChannels(raw);
    if (items.length === 0) {
        return out(
            block({ channels: "0 channels found" }),
            helpBlock([`Run \`expo-axi branch list${suffix}\` to inspect EAS branches`]),
        );
    }

    const rows = full ? items.map((item) => obj(item)) : items.map((item) => channelRow(item, extraFields));
    return out(
        block({
            count: countLine(rows.length, items.length),
            channels: rows,
        }),
        helpBlock([
            `Run \`expo-axi channel show <channel>${suffix}\` for mapping details`,
            `Run \`expo-axi channel point <channel> --branch <branch>${suffix}\` to preview changing a mapping`,
        ]),
    );
}

function extractSingleChannel(raw: unknown): Json {
    const record = obj(raw);
    const page = record["currentPage"];
    if (page !== undefined && page !== null && typeof page === "object" && !Array.isArray(page)) {
        return obj(page);
    }
    return record;
}

async function showChannel(args: string[]): Promise<string> {
    const command = "expo-axi channel show";
    const parsed = parseArgs(args, [FULL_FLAG, CWD_FLAG], command);
    const [name] = expectPositionals(parsed, 1, 1, `${command} <channel> [--full] [--cwd <dir>]`);
    const channelName = name ?? "";
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["channel:view", channelName, "--json", "--non-interactive"],
        cwd,
    });
    const item = extractSingleChannel(raw);
    if (full) {
        return block({ channel: item });
    }

    return block({
        channel: {
            name: orDash(item["name"] ?? channelName),
            id: orDash(item["id"]),
            branches: branchSummary(item),
            branch_mapping: orDash(item["branchMapping"]),
        },
    });
}

async function pointChannel(args: string[]): Promise<string> {
    const command = "expo-axi channel point";
    const parsed = parseArgs(args, [{ name: "--branch" }, CONFIRM_FLAG, CWD_FLAG], command);
    const usage = `${command} <channel> --branch <branch> [--confirm] [--cwd <dir>]`;
    const [name] = expectPositionals(parsed, 1, 1, usage);
    const channelName = name ?? "";
    const targetBranch = requireFlag(parsed, "--branch", usage);
    refuseInReadOnlyMode(command);

    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const currentRaw = await runCliJson({
        tool: "eas",
        args: ["channel:view", channelName, "--json", "--non-interactive"],
        cwd,
    });
    const current = extractSingleChannel(currentRaw);
    const currentBranches = branchNames(current);

    if (currentBranches.length === 1 && currentBranches[0] === targetBranch) {
        return renderNoop(
            "channel",
            { name: channelName, branch: targetBranch },
            `already pointed at branch '${targetBranch}'`,
        );
    }

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "channel point",
                channel: channelName,
                current_branches: currentBranches.length > 0 ? currentBranches.join(", ") : "(none)",
                target_branch: targetBranch,
                effect: `routes builds on channel '${channelName}' to OTA updates from branch '${targetBranch}'`,
            },
            `expo-axi channel point ${shellQuote(channelName)} --branch ${shellQuote(targetBranch)} --confirm${suffix}`,
        );
    }

    await runCliJson({
        tool: "eas",
        args: ["channel:edit", channelName, "--branch", targetBranch, "--non-interactive", "--json"],
        cwd,
    });
    return out(
        block({
            channel: {
                name: channelName,
                branch: targetBranch,
                result: "updated",
            },
        }),
        helpBlock([`Run \`expo-axi channel show ${shellQuote(channelName)}${suffix}\` to verify the mapping`]),
    );
}

export async function channelCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("channel requires a subcommand: list, show, or point", ["Run `expo-axi channel --help`"]);
    }
    const rest = args.slice(1);
    switch (subcommand) {
        case "list":
            return listChannels(rest);
        case "show":
            return showChannel(rest);
        case "point":
            return pointChannel(rest);
        default:
            throw usageError(`unknown channel subcommand '${subcommand}'`, [
                "valid subcommands: list, show, point",
                "Run `expo-axi channel --help`",
            ]);
    }
}
