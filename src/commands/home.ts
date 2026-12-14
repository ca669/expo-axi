import { CWD_FLAG, expectPositionals, flag, parseArgs } from "../args.js";
import { AxiError } from "../errors.js";
import { inspectLocalProject, resolveProjectDir } from "../project.js";
import { arr, block, helpBlock, type Json, obj, orDash, out, str, tally } from "../render.js";
import { isReadOnlyMode, runCli, runCliJson, stripAnsi } from "../runner.js";
import { cwdSuffix } from "../write.js";

const HOME_TIMEOUT_MS = 10_000;

async function easUser(cwd: string): Promise<{ user?: string; state: string }> {
    try {
        const result = await runCli({
            tool: "eas",
            args: ["whoami", "--non-interactive"],
            cwd,
            timeoutMs: HOME_TIMEOUT_MS,
        });
        const line = stripAnsi(result.stdout)
            .split(/\r?\n/)
            .map((entry) => entry.trim())
            .find((entry) => entry.length > 0);
        if (line !== undefined) {
            return { user: line, state: `logged in as ${line}` };
        }
        return { state: "logged in" };
    } catch (error) {
        if (error instanceof AxiError && error.code === "CLI_NOT_FOUND") {
            return { state: "eas CLI not installed" };
        }
        if (error instanceof AxiError && error.code === "AUTH_REQUIRED") {
            return { state: "not logged in" };
        }
        return { state: `unavailable (${error instanceof AxiError ? error.code : "ERROR"})` };
    }
}

async function easBuildsSummary(cwd: string): Promise<string> {
    try {
        const raw = await runCliJson({
            tool: "eas",
            args: ["build:list", "--json", "--non-interactive", "--limit", "10"],
            cwd,
            timeoutMs: HOME_TIMEOUT_MS,
        });
        const items = arr(raw);
        if (items.length === 0) {
            return "0 recent builds";
        }
        const statuses = items.map((item) => str(obj(item)["status"]).toLowerCase().replace(/_/g, "-"));
        return `${items.length} recent (${tally(statuses)})`;
    } catch (error) {
        return `unavailable (${error instanceof AxiError ? error.code : "ERROR"})`;
    }
}

async function easChannelsSummary(cwd: string): Promise<string> {
    try {
        const raw = await runCliJson({
            tool: "eas",
            args: ["channel:list", "--json", "--non-interactive", "--limit", "20"],
            cwd,
            timeoutMs: HOME_TIMEOUT_MS,
        });
        const items = Array.isArray(raw) ? raw : arr(obj(raw)["currentPage"]);
        if (items.length === 0) {
            return "0 channels";
        }
        const names = items.map((item) => str(obj(item)["name"])).filter(Boolean);
        return `${items.length} (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", ..." : ""})`;
    } catch (error) {
        return `unavailable (${error instanceof AxiError ? error.code : "ERROR"})`;
    }
}

/** Content-first live overview shown when running `expo-axi` with no command. Always exits 0. */
export async function homeCommand(args: string[]): Promise<string> {
    const parsed = parseArgs(args, [CWD_FLAG], "expo-axi");
    expectPositionals(parsed, 0, 0, "expo-axi [--cwd <dir>]");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);
    const local = inspectLocalProject(cwd);

    const projectBlock: Json = {
        directory: cwd,
        expo_project: local.hasExpoDep || local.configFile !== undefined,
        ...(local.appName !== undefined ? { name: local.appName } : {}),
        ...(local.slug !== undefined ? { slug: local.slug } : {}),
        ...(local.expoSdk !== undefined ? { expo_sdk: local.expoSdk } : {}),
        ...(local.configFile !== undefined ? { config_file: local.configFile } : {}),
        eas_config: local.hasEasJson
            ? local.easBuildProfiles.length > 0
                ? `profiles: ${local.easBuildProfiles.join(", ")}`
                : "present"
            : "missing",
        native_dirs:
            [...(local.hasIosDir ? ["ios"] : []), ...(local.hasAndroidDir ? ["android"] : [])].join(", ") || "none",
        ...(isReadOnlyMode() ? { mode: "read-only" } : {}),
    };

    const auth = await easUser(cwd);
    const easBlock: Json = { auth: auth.state };

    if (auth.user !== undefined && (local.hasExpoDep || local.hasEasJson || local.easProjectId !== undefined)) {
        const [builds, channels] = await Promise.all([easBuildsSummary(cwd), easChannelsSummary(cwd)]);
        easBlock["builds"] = builds;
        easBlock["channels"] = channels;
        if (local.easProjectId !== undefined) {
            easBlock["project_id"] = orDash(local.easProjectId);
        }
    }

    const help: string[] = [];
    if (!local.hasExpoDep && local.configFile === undefined) {
        help.push("Run inside an Expo project directory or pass --cwd <dir>");
    } else {
        help.push(`Run \`expo-axi config${suffix}\` or \`expo-axi doctor${suffix}\` for local diagnostics`);
    }
    if (auth.state === "not logged in") {
        help.push("Run `expo-axi auth login` or set EXPO_TOKEN for EAS Cloud commands");
    } else if (auth.user !== undefined) {
        help.push(`Run \`expo-axi build list${suffix}\` or \`expo-axi channel list${suffix}\` for EAS details`);
    }
    help.push("Run `expo-axi --help` for all commands (writes preview until --confirm)");

    return out(block({ project: projectBlock, eas: easBlock }), helpBlock(help));
}
