import { type FetchLatestOptions, fetchLatestVersion, isUpdateAvailable, parseSemver } from "axi-sdk-js";
import { expectPositionals, parseArgs } from "../args.js";
import { axiError } from "../errors.js";
import { block, helpBlock, out } from "../render.js";
import { VERSION } from "../version.js";

const PACKAGE_NAME = "expo-axi";

export const SELF_UPDATE_HELP = `usage: expo-axi self-update [--check]
flags[1]:
  --check (accepted for compatibility; self-update only reports)
notes:
  Reports the installed and latest published expo-axi version on npm; it never installs anything automatically.
examples[1]:
  expo-axi self-update
`;

let latestOptions: FetchLatestOptions = {};

export function setLatestVersionOptionsForTests(options: FetchLatestOptions | undefined): void {
    latestOptions = options ?? {};
}

export async function selfUpdateCommand(args: string[]): Promise<string> {
    const command = "expo-axi self-update";
    const parsed = parseArgs(args, [{ name: "--check", boolean: true }], command);
    expectPositionals(parsed, 0, 0, `${command} [--check]`);
    const latest = await fetchLatestVersion(PACKAGE_NAME, latestOptions);
    if (parseSemver(latest) === null || latest !== latest.trim()) {
        throw axiError("the npm registry returned an invalid version", "UPDATE_ERROR", [
            `Run \`npm view ${PACKAGE_NAME} version\` to check manually`,
        ]);
    }
    const available = isUpdateAvailable(VERSION, latest);
    return out(
        block({ current: VERSION, latest, status: available ? "update available" : "up to date" }),
        available ? helpBlock([`Ask the user to run \`npm install -g ${PACKAGE_NAME}@${latest}\``]) : undefined,
    );
}
