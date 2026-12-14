import { runAxiCli } from "axi-sdk-js";
import { AUTH_HELP, authCommand } from "./commands/auth.js";
import { BRANCH_HELP, branchCommand } from "./commands/branch.js";
import { BUILD_HELP, buildCommand } from "./commands/build.js";
import { CHANNEL_HELP, channelCommand } from "./commands/channel.js";
import { CONFIG_HELP, configCommand } from "./commands/config.js";
import { DEPS_HELP, depsCommand } from "./commands/deps.js";
import { DOCTOR_HELP, doctorCommand } from "./commands/doctor.js";
import { ENV_HELP, envCommand } from "./commands/env.js";
import { homeCommand } from "./commands/home.js";
import { PREBUILD_HELP, prebuildCommand } from "./commands/prebuild.js";
import { SELF_UPDATE_HELP, selfUpdateCommand } from "./commands/self-update.js";
import { SETUP_HELP, setupCommand } from "./commands/setup.js";
import { SUBMIT_HELP, submitCommand } from "./commands/submit.js";
import { UPDATE_HELP, updateCommand } from "./commands/update.js";
import { DESCRIPTION } from "./description.js";
import { AxiError, exitCodeForError } from "./errors.js";
import { renderErrorOutput, toJson } from "./render.js";
import { VERSION } from "./version.js";

const TOP_HELP = `usage: expo-axi [command] [args] [flags]
commands[13]:
  (none)=live Expo/EAS overview, config, doctor, deps, prebuild, build, update, channel, branch, submit, env, auth, setup, self-update
flags[6]:
  --cwd <dir> (target project directory), --confirm (execute writes; preview without it), --limit/--full/--fields (on lists/views), --json (JSON instead of TOON, anywhere), --help/-h (after a command; alone for this page), -v/-V/--version
notes:
  All Expo and EAS calls run non-interactively with CI=1 and EXPO_NO_TELEMETRY=1.
  Writes (deps fix, prebuild, build create|cancel, update publish, channel point, branch create|delete, submit create, env set|delete, setup hooks) preview until --confirm is given.
  Secret safety: \`env list\` prints metadata only; \`env set\` refuses --value on the command line (use --value-stdin or --value-file); \`config\` redacts secret-looking keys.
  Set EXPO_AXI_READ_ONLY=1 to block all writes and auth login/logout.
examples[8]:
  expo-axi
  expo-axi config
  expo-axi doctor
  expo-axi deps check
  expo-axi build list --limit 10
  expo-axi build logs <build-id>
  expo-axi update publish --branch preview --message "Fix layout"
  expo-axi env list --environment production
`;

const COMMAND_HELP: Readonly<Record<string, string>> = {
    config: CONFIG_HELP,
    doctor: DOCTOR_HELP,
    deps: DEPS_HELP,
    prebuild: PREBUILD_HELP,
    build: BUILD_HELP,
    update: UPDATE_HELP,
    channel: CHANNEL_HELP,
    branch: BRANCH_HELP,
    submit: SUBMIT_HELP,
    env: ENV_HELP,
    auth: AUTH_HELP,
    setup: SETUP_HELP,
    "self-update": SELF_UPDATE_HELP,
};

type Handler = (args: string[]) => Promise<string>;

function commandHandlers(): Readonly<Record<string, Handler>> {
    return {
        config: configCommand,
        doctor: doctorCommand,
        deps: depsCommand,
        prebuild: prebuildCommand,
        build: buildCommand,
        // Shadows axi-sdk-js's built-in `update` so `expo-axi update` serves EAS Updates.
        update: updateCommand,
        channel: channelCommand,
        branch: branchCommand,
        submit: submitCommand,
        env: envCommand,
        auth: authCommand,
        setup: setupCommand,
        "self-update": selfUpdateCommand,
    };
}

function withShortHelp(name: string, handler: Handler): Handler {
    return async (args) => {
        if (args.includes("-h")) {
            return (COMMAND_HELP[name] ?? "").trimEnd();
        }
        return handler(args);
    };
}

export function formatError(error: unknown): { output: string; exitCode: number } {
    const axi =
        error instanceof AxiError
            ? error
            : new AxiError(`internal error: ${error instanceof Error ? error.message : String(error)}`, "UNKNOWN", [
                  "Re-run with the same arguments; if it persists, report it",
              ]);
    return {
        output: `${renderErrorOutput(axi.message, axi.code, axi.suggestions)}\n`,
        exitCode: exitCodeForError(axi),
    };
}

export interface Writer {
    write: (chunk: string) => unknown;
}

export interface MainOptions {
    argv?: string[];
    stdout?: Writer;
}

function hoistLeadingCwd(args: readonly string[]): { argv: string[]; homeArgs: string[] } {
    const first = args[0];
    if (first === "--cwd" && args.length >= 2) {
        const dir = args[1] ?? "";
        const rest = args.slice(2);
        if (rest.length === 0) {
            return { argv: [], homeArgs: ["--cwd", dir] };
        }
        return { argv: [...rest, "--cwd", dir], homeArgs: [] };
    }
    if (first?.startsWith("--cwd=")) {
        const rest = args.slice(1);
        if (rest.length === 0) {
            return { argv: [], homeArgs: [first] };
        }
        return { argv: [...rest, first], homeArgs: [] };
    }
    return { argv: [...args], homeArgs: [] };
}

export async function main(options: MainOptions = {}): Promise<void> {
    const rawArgv = options.argv ?? process.argv.slice(2);
    const jsonMode = rawArgv.includes("--json");
    const stripped = rawArgv.filter((arg) => arg !== "--json");
    const normalized = stripped.length === 1 && stripped[0] === "-h" ? ["--help"] : stripped;
    const { argv, homeArgs } = hoistLeadingCwd(normalized);

    let buffered = "";
    const targetStdout = options.stdout ?? process.stdout;
    const capture: Writer = {
        write: (chunk: string) => {
            buffered += chunk;
            return true;
        },
    };

    const commands: Record<string, Handler> = {};
    for (const [name, handler] of Object.entries(commandHandlers())) {
        commands[name] = withShortHelp(name, handler);
    }

    await runAxiCli({
        description: DESCRIPTION,
        version: VERSION,
        packageName: "expo-axi",
        argv,
        topLevelHelp: TOP_HELP,
        commands,
        home: (args) => homeCommand([...homeArgs, ...args]),
        getCommandHelp: (command) => COMMAND_HELP[command],
        stdout: jsonMode ? capture : targetStdout,
        renderUnknownCommand: (command) =>
            `${renderErrorOutput(`unknown command: ${command}`, "VALIDATION_ERROR", [
                "Run `expo-axi --help` to see available commands",
            ])}\n`,
        formatError,
    });

    if (jsonMode && buffered !== "") {
        targetStdout.write(toJson(buffered));
    }
}
