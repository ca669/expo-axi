import { bool, CWD_FLAG, expectPositionals, flag, parseArgs } from "../args.js";
import { usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import { block, helpBlock, out } from "../render.js";
import { refuseInReadOnlyMode, runCli, stripAnsi } from "../runner.js";
import { CONFIRM_FLAG, cwdSuffix, renderNoop, renderPreview } from "../write.js";

export const DEPS_HELP = `usage: expo-axi deps <check|fix> [flags]
subcommands[2]:
  check=verify installed packages against the current Expo SDK
  fix=update mismatched packages to SDK-compatible versions (previews until --confirm)
flags[2]:
  --confirm (on fix; preview without it), --cwd <dir>
examples[3]:
  expo-axi deps check
  expo-axi deps fix
  expo-axi deps fix --confirm
`;

export interface PackageMismatch {
    package: string;
    installed: string;
    expected: string;
}

/**
 * Parses `expo install --check` output lines such as:
 *   expo-router@4.0.1 - expected version: ~4.0.15
 *   react-native@0.76.3 (expected: 0.76.5)
 */
export function parseInstallCheckOutput(raw: string): PackageMismatch[] {
    const cleaned = stripAnsi(raw);
    const mismatches: PackageMismatch[] = [];
    const seen = new Set<string>();

    for (const line of cleaned.split(/\r?\n/)) {
        const trimmed = line.trim();
        const dashMatch = /^([@\w./-]+)@([^\s]+)\s+-\s+expected(?:\s+version)?:\s*([^\s)]+)/i.exec(trimmed);
        if (dashMatch !== null) {
            const pkg = dashMatch[1] ?? "";
            if (!seen.has(pkg)) {
                seen.add(pkg);
                mismatches.push({
                    package: pkg,
                    installed: dashMatch[2] ?? "-",
                    expected: dashMatch[3] ?? "-",
                });
            }
            continue;
        }
        const parenMatch = /^([@\w./-]+)@([^\s]+)\s+\(expected(?:\s+version)?:\s*([^)]+)\)/i.exec(trimmed);
        if (parenMatch !== null) {
            const pkg = parenMatch[1] ?? "";
            if (!seen.has(pkg)) {
                seen.add(pkg);
                mismatches.push({
                    package: pkg,
                    installed: parenMatch[2] ?? "-",
                    expected: (parenMatch[3] ?? "-").trim(),
                });
            }
        }
    }
    return mismatches;
}

async function runCheck(cwd: string): Promise<{ mismatches: PackageMismatch[]; raw: string; exitCode: number }> {
    const result = await runCli({
        tool: "expo",
        args: ["install", "--check"],
        cwd,
        allowNonZero: true,
    });
    const raw = stripAnsi(`${result.stdout}\n${result.stderr}`).trim();
    return {
        mismatches: parseInstallCheckOutput(raw),
        raw,
        exitCode: result.exitCode,
    };
}

export async function depsCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("deps requires a subcommand: check or fix", ["Run `expo-axi deps --help`"]);
    }
    const rest = args.slice(1);
    if (subcommand === "check") {
        const command = "expo-axi deps check";
        const parsed = parseArgs(rest, [CWD_FLAG], command);
        expectPositionals(parsed, 0, 0, `${command} [--cwd <dir>]`);
        const explicitCwd = flag(parsed, "--cwd");
        const cwd = resolveProjectDir(explicitCwd);
        const suffix = cwdSuffix(explicitCwd);

        const { mismatches, exitCode } = await runCheck(cwd);
        if (mismatches.length === 0 && exitCode === 0) {
            return block({
                deps: "0 mismatched Expo packages found",
            });
        }
        if (mismatches.length === 0) {
            return out(
                block({
                    deps: {
                        status: "check reported issues (unparsed output)",
                        exit_code: exitCode,
                    },
                }),
                helpBlock([`Run \`expo-axi doctor${suffix}\` for detailed diagnostics`]),
            );
        }
        return out(
            block({
                count: mismatches.length,
                mismatches,
            }),
            helpBlock([`Run \`expo-axi deps fix${suffix}\` to preview the package updates`]),
        );
    }

    if (subcommand === "fix") {
        const command = "expo-axi deps fix";
        const parsed = parseArgs(rest, [CONFIRM_FLAG, CWD_FLAG], command);
        expectPositionals(parsed, 0, 0, `${command} [--confirm] [--cwd <dir>]`);
        refuseInReadOnlyMode(command);
        const explicitCwd = flag(parsed, "--cwd");
        const cwd = resolveProjectDir(explicitCwd);
        const suffix = cwdSuffix(explicitCwd);

        const { mismatches, exitCode } = await runCheck(cwd);
        if (mismatches.length === 0 && exitCode === 0) {
            return renderNoop("deps", { directory: cwd }, "all Expo packages already match the SDK");
        }

        if (!bool(parsed, "--confirm")) {
            return renderPreview(
                {
                    action: "deps fix",
                    directory: cwd,
                    packages_to_update: mismatches.length,
                    ...(mismatches.length > 0 ? { mismatches } : {}),
                    effect: "updates mismatched Expo packages in package.json and lockfile",
                },
                `expo-axi deps fix --confirm${suffix}`,
            );
        }

        await runCli({
            tool: "expo",
            args: ["install", "--fix"],
            cwd,
            timeoutMs: 180_000,
        });
        return out(
            block({
                deps: {
                    action: "fix",
                    directory: cwd,
                    updated: mismatches.length,
                    result: "updated",
                },
            }),
            helpBlock([`Run \`expo-axi deps check${suffix}\` to verify all versions match`]),
        );
    }

    throw usageError(`unknown deps subcommand '${subcommand}'`, [
        "valid subcommands: check, fix",
        "Run `expo-axi deps --help`",
    ]);
}
