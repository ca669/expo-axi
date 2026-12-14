import { bool, CWD_FLAG, enumFlag, expectPositionals, flag, parseArgs } from "../args.js";
import { inspectLocalProject, resolveProjectDir } from "../project.js";
import { block, helpBlock, out } from "../render.js";
import { refuseInReadOnlyMode, runCli } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderPreview } from "../write.js";

const PLATFORMS = ["ios", "android", "all"] as const;

export const PREBUILD_HELP = `usage: expo-axi prebuild [--platform ios|android|all] [--clean] [--no-install] [--confirm] [--cwd <dir>]
flags[5]:
  --platform <ios|android|all> (default: all), --clean (delete and regenerate native dirs), --no-install (skip npm/pod install), --confirm (execute; preview without it), --cwd <dir>
notes:
  Generates native ios/ and android/ directories via \`expo prebuild --no-install\` or full install.
  Always previews what exists and whether --clean will wipe native folders until --confirm is given.
examples[3]:
  expo-axi prebuild --platform ios
  expo-axi prebuild --clean --confirm
  expo-axi prebuild --platform android --no-install --confirm
`;

export async function prebuildCommand(args: string[]): Promise<string> {
    const command = "expo-axi prebuild";
    const parsed = parseArgs(
        args,
        [
            { name: "--platform" },
            { name: "--clean", boolean: true },
            { name: "--no-install", boolean: true },
            CONFIRM_FLAG,
            CWD_FLAG,
        ],
        command,
    );
    expectPositionals(
        parsed,
        0,
        0,
        `${command} [--platform ios|android|all] [--clean] [--no-install] [--confirm] [--cwd <dir>]`,
    );
    refuseInReadOnlyMode(command);

    const platform = enumFlag(parsed, "--platform", PLATFORMS, "all") ?? "all";
    const clean = bool(parsed, "--clean");
    const noInstall = bool(parsed, "--no-install");
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const suffix = cwdSuffix(explicitCwd);
    const local = inspectLocalProject(cwd);

    const existingDirs = [...(local.hasIosDir ? ["ios/"] : []), ...(local.hasAndroidDir ? ["android/"] : [])];

    const pinnedFlags = [
        ...(platform !== "all" ? [`--platform ${platform}`] : []),
        ...(clean ? ["--clean"] : []),
        ...(noInstall ? ["--no-install"] : []),
        "--confirm",
    ].join(" ");

    if (!bool(parsed, "--confirm")) {
        const effect = clean
            ? `deletes existing native directories (${existingDirs.join(", ") || "none present"}) and regenerates them for ${platform}`
            : `generates or updates native directories for ${platform} without deleting existing ones`;
        return renderPreview(
            {
                action: "prebuild",
                directory: cwd,
                platform,
                clean,
                install_dependencies: !noInstall,
                existing_native_dirs: existingDirs.length > 0 ? existingDirs.join(", ") : "(none)",
                effect,
            },
            `expo-axi prebuild ${pinnedFlags}${suffix}`,
        );
    }

    const cliArgs = ["prebuild", "--platform", platform];
    if (clean) {
        cliArgs.push("--clean");
    }
    if (noInstall) {
        cliArgs.push("--no-install");
    }
    await runCli({
        tool: "expo",
        args: cliArgs,
        cwd,
        timeoutMs: 300_000,
    });

    return out(
        block({
            prebuild: {
                directory: cwd,
                platform,
                clean,
                install_dependencies: !noInstall,
                result: "completed",
            },
        }),
        helpBlock([`Run \`expo-axi doctor${suffix}\` to verify the generated native configuration`]),
    );
}
