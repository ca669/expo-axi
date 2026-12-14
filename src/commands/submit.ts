import { bool, CWD_FLAG, enumFlag, expectPositionals, flag, parseArgs, requireFlag } from "../args.js";
import { usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import { block, obj, orDash, shellQuote, str } from "../render.js";
import { refuseInReadOnlyMode, runCliJson } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderPreview } from "../write.js";

const SUBMIT_PLATFORMS = ["ios", "android"] as const;

export const SUBMIT_HELP = `usage: expo-axi submit create --platform ios|android (--id <build-id> | --latest) [--profile <name>] [--no-wait] [--confirm] [--cwd <dir>]
subcommands[1]:
  create=submit a finished EAS build to the App Store or Google Play (previews until --confirm)
flags[6]:
  --platform <ios|android>, --id <build-id>, --latest, --profile <name> (default: production), --no-wait, --confirm, --cwd <dir>
examples[2]:
  expo-axi submit create --platform ios --latest --profile production
  expo-axi submit create --platform android --id <build-id> --confirm
`;

async function createSubmission(args: string[]): Promise<string> {
    const command = "expo-axi submit create";
    const parsed = parseArgs(
        args,
        [
            { name: "--platform" },
            { name: "--id" },
            { name: "--latest", boolean: true },
            { name: "--profile" },
            { name: "--no-wait", boolean: true },
            CONFIRM_FLAG,
            CWD_FLAG,
        ],
        command,
    );
    const usage = `${command} --platform ios|android (--id <build-id> | --latest) [--profile <name>] [--no-wait] [--confirm]`;
    expectPositionals(parsed, 0, 0, usage);
    refuseInReadOnlyMode(command);

    requireFlag(parsed, "--platform", usage);
    const platform = enumFlag(parsed, "--platform", SUBMIT_PLATFORMS) ?? "ios";
    const buildId = flag(parsed, "--id");
    const latest = bool(parsed, "--latest");
    if ((buildId === undefined && !latest) || (buildId !== undefined && latest)) {
        throw usageError("specify exactly one of --id <build-id> or --latest", [`usage: ${usage}`]);
    }
    const profile = flag(parsed, "--profile") ?? "production";
    const noWait = bool(parsed, "--no-wait");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);

    let resolvedBuildId = buildId;
    let buildMeta: Record<string, unknown> = {};
    if (buildId !== undefined) {
        const rawBuild = await runCliJson({
            tool: "eas",
            args: ["build:view", buildId, "--json"],
            cwd,
        });
        const buildObj = obj(rawBuild);
        buildMeta = {
            build_status: orDash(str(buildObj["status"]).toLowerCase()),
            app_version: orDash(buildObj["appVersion"]),
            build_number: orDash(buildObj["appBuildVersion"]),
        };
    }

    const pinned = [
        "expo-axi submit create",
        `--platform ${platform}`,
        ...(resolvedBuildId !== undefined ? [`--id ${shellQuote(resolvedBuildId)}`] : ["--latest"]),
        `--profile ${shellQuote(profile)}`,
        ...(noWait ? ["--no-wait"] : []),
        "--confirm",
    ].join(" ");

    if (!bool(parsed, "--confirm")) {
        const store = platform === "ios" ? "Apple App Store Connect" : "Google Play Console";
        return renderPreview(
            {
                action: "submit create",
                directory: cwd,
                platform,
                profile,
                target_build: resolvedBuildId ?? "latest finished build",
                ...buildMeta,
                wait: !noWait,
                effect: `submits the ${platform} build to ${store} using submit profile '${profile}'`,
            },
            `${pinned}${suffix}`,
        );
    }

    const cliArgs = ["submit", "--platform", platform, "--profile", profile, "--non-interactive", "--json"];
    if (resolvedBuildId !== undefined) {
        cliArgs.push("--id", resolvedBuildId);
    } else {
        cliArgs.push("--latest");
    }
    if (noWait) {
        cliArgs.push("--no-wait");
    }

    const raw = await runCliJson({
        tool: "eas",
        args: cliArgs,
        cwd,
        timeoutMs: noWait ? 60_000 : 600_000,
    });
    const submission = obj(Array.isArray(raw) ? raw[0] : raw);
    resolvedBuildId = resolvedBuildId ?? (str(submission["buildId"]) || undefined);

    return block({
        submission: {
            id: orDash(submission["id"]),
            platform,
            profile,
            status: orDash(str(submission["status"]).toLowerCase() || "submitted"),
            ...(resolvedBuildId !== undefined ? { build_id: resolvedBuildId } : {}),
        },
    });
}

export async function submitCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("submit requires a subcommand: create", ["Run `expo-axi submit --help`"]);
    }
    if (subcommand === "create") {
        return createSubmission(args.slice(1));
    }
    throw usageError(`unknown submit subcommand '${subcommand}'`, [
        "valid subcommands: create",
        "Run `expo-axi submit --help`",
    ]);
}
