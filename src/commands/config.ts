import { bool, CWD_FLAG, enumFlag, expectPositionals, flag, FULL_FLAG, parseArgs } from "../args.js";
import { resolveProjectDir } from "../project.js";
import {
    arr,
    block,
    dig,
    hasLongString,
    helpBlock,
    type Json,
    obj,
    orDash,
    out,
    redactSecrets,
    str,
    truncateDeep,
} from "../render.js";
import { runCliJson } from "../runner.js";
import { cwdSuffix } from "../write.js";

const CONFIG_TYPES = ["public", "prebuild", "introspect"] as const;

export const CONFIG_HELP = `usage: expo-axi config [--type public|prebuild|introspect] [--full] [--cwd <dir>]
flags[3]:
  --type <public|prebuild|introspect> (default: public), --full (complete redacted config), --cwd <dir>
notes:
  Shows a compact summary of the resolved Expo app config instead of dumping hundreds of lines of JSON.
  Secret-looking keys (tokens, passwords, private keys, DSNs) are always redacted, including with --full.
examples[3]:
  expo-axi config
  expo-axi config --type prebuild
  expo-axi config --full
`;

function pluginNames(rawPlugins: unknown): string[] {
    return arr(rawPlugins)
        .map((entry) => {
            if (typeof entry === "string") {
                return entry;
            }
            if (Array.isArray(entry) && typeof entry[0] === "string") {
                return entry[0];
            }
            return "";
        })
        .filter(Boolean);
}

function formatRuntimeVersion(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    const record = obj(value);
    const policy = str(record["policy"]);
    if (policy !== "") {
        return `policy:${policy}`;
    }
    return "-";
}

export async function configCommand(args: string[]): Promise<string> {
    const command = "expo-axi config";
    const parsed = parseArgs(args, [{ name: "--type" }, FULL_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--type public|prebuild|introspect] [--full] [--cwd <dir>]`);
    const configType = enumFlag(parsed, "--type", CONFIG_TYPES, "public") ?? "public";
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const full = bool(parsed, "--full");

    const raw = await runCliJson({
        tool: "expo",
        args: ["config", "--json", "--type", configType],
        cwd,
    });
    const safe = obj(redactSecrets(raw));
    const suffix = cwdSuffix(explicitCwd);

    if (full) {
        return block({ config: safe });
    }

    const plugins = pluginNames(safe["plugins"]);
    const extraKeys = Object.keys(obj(safe["extra"]));
    const platforms = arr(safe["platforms"])
        .map((item) => str(item))
        .filter(Boolean);

    const summary: Json = {
        name: orDash(safe["name"]),
        slug: orDash(safe["slug"]),
        version: orDash(safe["version"]),
        sdk_version: orDash(safe["sdkVersion"]),
        runtime_version: formatRuntimeVersion(safe["runtimeVersion"]),
        platforms: platforms.length > 0 ? platforms.join(", ") : "-",
        ios_bundle_id: orDash(dig(safe, "ios", "bundleIdentifier")),
        android_package: orDash(dig(safe, "android", "package")),
        eas_project_id: orDash(dig(safe, "extra", "eas", "projectId")),
        plugins_count: plugins.length,
        ...(plugins.length > 0 ? { plugins } : {}),
        extra_keys: extraKeys.length > 0 ? extraKeys.join(", ") : "(none)",
    };

    const truncated = hasLongString(summary);
    const rendered = truncated ? obj(truncateDeep(summary)) : summary;
    const typeFlag = configType === "public" ? "" : ` --type ${configType}`;
    return out(
        block({ config: rendered }),
        helpBlock([`Run \`expo-axi config${typeFlag} --full${suffix}\` for the full redacted Expo config`]),
    );
}
