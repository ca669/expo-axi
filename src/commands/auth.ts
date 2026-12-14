import { CWD_FLAG, expectPositionals, flag, parseArgs } from "../args.js";
import { axiError, usageError } from "../errors.js";
import { resolveProjectDir } from "../project.js";
import { block, helpBlock, out } from "../render.js";
import { refuseInReadOnlyMode, runCli, runInteractiveEas, stripAnsi } from "../runner.js";

export const AUTH_HELP = `usage: expo-axi auth <status|login|logout> [--cwd <dir>]
subcommands[3]:
  status=check EAS login status and authentication source (never prints tokens)
  login=run interactive EAS login for a human (refused in read-only mode)
  logout=clear the local EAS session (refused in read-only mode)
flags[1]:
  --cwd <dir>
notes:
  For non-interactive CI or agent environments, set EXPO_TOKEN in the environment rather than passing a token flag.
examples[3]:
  expo-axi auth status
  expo-axi auth login
  expo-axi auth logout
`;

export async function authCommand(args: string[]): Promise<string> {
    const subcommand = args[0];
    if (subcommand === undefined || subcommand.startsWith("-")) {
        throw usageError("auth requires a subcommand: status, login, or logout", ["Run `expo-axi auth --help`"]);
    }
    const rest = args.slice(1);
    const command = `expo-axi auth ${subcommand}`;
    const parsed = parseArgs(rest, [CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--cwd <dir>]`);
    const cwd = resolveProjectDir(flag(parsed, "--cwd"));

    if (subcommand === "status") {
        const result = await runCli({
            tool: "eas",
            args: ["whoami", "--non-interactive"],
            cwd,
            allowNonZero: true,
        });
        const source = process.env["EXPO_TOKEN"] ? "EXPO_TOKEN env" : "local session";
        if (result.exitCode !== 0) {
            return out(
                block({
                    auth: {
                        authenticated: false,
                        source,
                    },
                }),
                helpBlock(["Run `expo-axi auth login` or set EXPO_TOKEN in the environment"]),
            );
        }
        const user =
            stripAnsi(result.stdout)
                .split(/\r?\n/)
                .map((line) => line.trim())
                .find((line) => line.length > 0) ?? "unknown";
        return block({
            auth: {
                authenticated: true,
                user,
                source,
            },
        });
    }

    if (subcommand === "login") {
        refuseInReadOnlyMode(command);
        const code = await runInteractiveEas(["login"], cwd);
        if (code !== 0) {
            throw axiError(`EAS login exited with code ${code}`, "AUTH_ERROR", [
                "Retry `expo-axi auth login` or set EXPO_TOKEN in the environment",
            ]);
        }
        return out(
            block({ auth: { result: "logged in" } }),
            helpBlock(["Run `expo-axi auth status` to verify the active account"]),
        );
    }

    if (subcommand === "logout") {
        refuseInReadOnlyMode(command);
        const code = await runInteractiveEas(["logout"], cwd);
        if (code !== 0) {
            throw axiError(`EAS logout exited with code ${code}`, "AUTH_ERROR");
        }
        return block({ auth: { result: "logged out" } });
    }

    throw usageError(`unknown auth subcommand '${subcommand}'`, [
        "valid subcommands: status, login, logout",
        "Run `expo-axi auth --help`",
    ]);
}
