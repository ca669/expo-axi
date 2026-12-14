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
} from "../args.js";
import { AxiError, usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import {
    arr,
    block,
    countLine,
    dig,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    shellQuote,
    shortDate,
    str,
} from "../render.js";
import { refuseInReadOnlyMode, runCliJson } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderNoop, renderPreview } from "../write.js";

const BRANCH_LIST_FIELDS = ["id"] as const;

export const BRANCH_HELP = `usage: expo-axi branch <list|show|create|delete> [args] [flags]
subcommands[4]:
  list=list EAS update branches (--limit, --fields, --full)
  show <name>=show branch details and latest update (--full)
  create <name>=create an EAS update branch (idempotent; previews until --confirm)
  delete <name>=delete an EAS update branch (idempotent; previews until --confirm)
flags[2]:
  --cwd <dir> (project directory), --json (JSON instead of TOON)
examples[4]:
  expo-axi branch list
  expo-axi branch show production
  expo-axi branch create release-2.0 --confirm
  expo-axi branch delete old-preview --confirm
`;

function extractBranches(raw: unknown): unknown[] {
    if (Array.isArray(raw)) {
        return raw;
    }
    const record = obj(raw);
    if (Array.isArray(record["currentPage"])) {
        return record["currentPage"];
    }
    return [];
}

function branchRow(raw: unknown, extraFields: readonly string[]): Json {
    const item = obj(raw);
    const updates = arr(item["updates"]);
    const latest = obj(updates[0]);
    const row: Json = {
        name: orDash(item["name"]),
        latest_runtime: orDash(dig(latest, "runtime", "version") ?? latest["runtimeVersion"]),
        latest_update: shortDate(str(latest["createdAt"])),
    };
    for (const field of extraFields) {
        row[field] = orDash(item[field]);
    }
    return row;
}

async function fetchBranch(name: string, cwd: string): Promise<Json | undefined> {
    try {
        const raw = await runCliJson({
            tool: "eas",
            args: ["branch:view", name, "--json", "--non-interactive", "--limit", "5"],
            cwd,
        });
        return obj(raw);
    } catch (error) {
        if (error instanceof AxiError && error.code === "NOT_FOUND") {
            return undefined;
        }
        throw error;
    }
}

async function listBranches(args: string[]): Promise<string> {
    const command = "expo-axi branch list";
    const parsed = parseArgs(args, [LIMIT_FLAG, FIELDS_FLAG, FULL_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--limit <1-100>] [--fields <a,b>] [--full]`);
    const limit = intFlag(parsed, "--limit", 50, { min: 1, max: 100 });
    const extraFields = parseFieldsFlag(parsed, BRANCH_LIST_FIELDS);
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["branch:list", "--json", "--non-interactive", "--limit", String(limit)],
        cwd,
    });
    const items = extractBranches(raw);
    if (items.length === 0) {
        return out(
            block({ branches: "0 branches found" }),
            helpBlock([`Run \`expo-axi branch create main${suffix}\` to preview creating a branch`]),
        );
    }

    const rows = full ? items.map((item) => obj(item)) : items.map((item) => branchRow(item, extraFields));
    return out(
        block({
            count: countLine(rows.length, items.length),
            branches: rows,
        }),
        helpBlock([`Run \`expo-axi branch show <name>${suffix}\` for branch details`]),
    );
}

async function showBranch(args: string[]): Promise<string> {
    const command = "expo-axi branch show";
    const parsed = parseArgs(args, [LIMIT_FLAG, FULL_FLAG, CWD_FLAG], command);
    const [name] = expectPositionals(parsed, 1, 1, `${command} <name> [--limit <1-50>] [--full]`);
    const branchName = name ?? "";
    const limit = intFlag(parsed, "--limit", 10, { min: 1, max: 50 });
    const full = bool(parsed, "--full");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);

    const raw = await runCliJson({
        tool: "eas",
        args: ["branch:view", branchName, "--json", "--non-interactive", "--limit", String(limit)],
        cwd,
    });
    const item = obj(raw);
    if (full) {
        return block({ branch: item });
    }

    const updates = arr(item["currentPage"] ?? item["updates"]).map((entry) => {
        const update = obj(entry);
        return {
            group: orDash(update["group"] ?? update["id"]),
            runtime_version: orDash(dig(update, "runtime", "version") ?? update["runtimeVersion"]),
            message: orDash(update["message"]),
            created: shortDate(str(update["createdAt"])),
        };
    });

    return block({
        branch: {
            name: orDash(item["name"] ?? branchName),
            id: orDash(item["id"]),
            updates_shown: updates.length,
        },
        ...(updates.length > 0 ? { updates } : { updates: "0 updates on this branch" }),
    });
}

async function createBranch(args: string[]): Promise<string> {
    const command = "expo-axi branch create";
    const parsed = parseArgs(args, [CONFIRM_FLAG, CWD_FLAG], command);
    const [name] = expectPositionals(parsed, 1, 1, `${command} <name> [--confirm] [--cwd <dir>]`);
    const branchName = name ?? "";
    refuseInReadOnlyMode(command);
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const existing = await fetchBranch(branchName, cwd);
    if (existing !== undefined) {
        return renderNoop("branch", { name: branchName, id: orDash(existing["id"]) }, "already exists");
    }

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "branch create",
                name: branchName,
                directory: cwd,
                effect: `creates EAS update branch '${branchName}'`,
            },
            `expo-axi branch create ${shellQuote(branchName)} --confirm${suffix}`,
        );
    }

    const raw = await runCliJson({
        tool: "eas",
        args: ["branch:create", branchName, "--non-interactive", "--json"],
        cwd,
    });
    const created = obj(raw);
    return out(
        block({
            branch: {
                name: orDash(created["name"] ?? branchName),
                id: orDash(created["id"]),
                result: "created",
            },
        }),
        helpBlock([
            `Run \`expo-axi update publish --branch ${shellQuote(branchName)} --message "..."${suffix}\` to preview an OTA publish`,
        ]),
    );
}

async function deleteBranch(args: string[]): Promise<string> {
    const command = "expo-axi branch delete";
    const parsed = parseArgs(args, [CONFIRM_FLAG, CWD_FLAG], command);
    const [name] = expectPositionals(parsed, 1, 1, `${command} <name> [--confirm] [--cwd <dir>]`);
    const branchName = name ?? "";
    refuseInReadOnlyMode(command);
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    const existing = await fetchBranch(branchName, cwd);
    if (existing === undefined) {
        return renderNoop("branch", { name: branchName }, "does not exist");
    }

    if (!bool(parsed, "--confirm")) {
        return renderPreview(
            {
                action: "branch delete",
                name: branchName,
                id: orDash(existing["id"]),
                effect: `permanently deletes EAS update branch '${branchName}' and its update history`,
            },
            `expo-axi branch delete ${shellQuote(branchName)} --confirm${suffix}`,
        );
    }

    await runCliJson({
        tool: "eas",
        args: ["branch:delete", branchName, "--non-interactive", "--json"],
        cwd,
    });
    return block({
        branch: {
            name: branchName,
            result: "deleted",
        },
    });
}

export async function branchCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("branch requires a subcommand: list, show, create, or delete", [
            "Run `expo-axi branch --help`",
        ]);
    }
    const rest = args.slice(1);
    switch (subcommand) {
        case "list":
            return listBranches(rest);
        case "show":
            return showBranch(rest);
        case "create":
            return createBranch(rest);
        case "delete":
            return deleteBranch(rest);
        default:
            throw usageError(`unknown branch subcommand '${subcommand}'`, [
                "valid subcommands: list, show, create, delete",
                "Run `expo-axi branch --help`",
            ]);
    }
}
