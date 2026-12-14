import { usageError } from "./errors.js";

export interface FlagSpec {
    name: string;
    boolean?: boolean;
    /** A value flag that may be given several times; every occurrence is collected in order. */
    repeatable?: boolean;
}

export interface ParsedArgs {
    values: Map<string, string>;
    lists: Map<string, string[]>;
    bools: Set<string>;
    positionals: string[];
}

export const CWD_FLAG: FlagSpec = { name: "--cwd" };
export const FULL_FLAG: FlagSpec = { name: "--full", boolean: true };
export const LIMIT_FLAG: FlagSpec = { name: "--limit" };
export const FIELDS_FLAG: FlagSpec = { name: "--fields" };

/** Flags agents commonly carry over from raw `expo` / `eas` CLIs. */
const RENAMED: Readonly<Record<string, string>> = {
    "--max": "--limit",
    "--output": "--json",
    "-o": "--json",
    "--dir": "--cwd",
    "--project-dir": "--cwd",
    "-m": "--message",
    "-b": "--branch",
    "-p": "--platform",
};

/** Flags deliberately refused for safety or non-interactive guarantees. */
const REFUSED: Readonly<Record<string, string>> = {
    "--non-interactive": "--non-interactive is not needed; expo-axi is always non-interactive",
    "--yes": "--yes is not supported; use --confirm for write commands",
    "-y": "-y is not supported; use --confirm for write commands",
    "--value":
        "--value is not supported (values on the command line leak into shell history and the process list); use --value-stdin or --value-file <path> instead",
    "--token":
        "--token is not supported on the command line; set EXPO_TOKEN in the environment or run `expo-axi auth login`",
};

/**
 * Every flag must be declared; unknown flags fail loud (exit 2) with the valid set inline.
 * Supports `--flag value`, `--flag=value`, boolean flags, and a `--` terminator.
 */
export function parseArgs(args: readonly string[], specs: readonly FlagSpec[], command: string): ParsedArgs {
    const byName = new Map(specs.map((spec) => [spec.name, spec]));
    const parsed: ParsedArgs = {
        values: new Map(),
        lists: new Map(),
        bools: new Set(),
        positionals: [],
    };
    const unknown: string[] = [];

    for (let i = 0; i < args.length; i++) {
        const token = args[i] ?? "";
        if (token === "--") {
            parsed.positionals.push(...args.slice(i + 1));
            break;
        }
        if (token === "-" || !token.startsWith("-")) {
            parsed.positionals.push(token);
            continue;
        }
        const eq = token.indexOf("=");
        const name = eq === -1 ? token : token.slice(0, eq);
        const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
        if (name === "--help" || name === "-h") {
            continue;
        }
        const spec = byName.get(name);
        if (!spec) {
            if (!unknown.includes(name)) {
                unknown.push(name);
            }
            continue;
        }
        if (spec.boolean) {
            if (inlineValue !== undefined) {
                throw usageError(`${spec.name} does not take a value`, [`Run \`${command} --help\``]);
            }
            parsed.bools.add(spec.name);
            continue;
        }
        let value = inlineValue;
        if (value === undefined) {
            const next = args[i + 1];
            if (next === undefined || next === "--" || byName.has(next)) {
                throw usageError(`${spec.name} requires a value`, [`Run \`${command} --help\``]);
            }
            value = next;
            i++;
        }
        if (value.trim() === "") {
            throw usageError(`${spec.name} requires a non-empty value`);
        }
        if (spec.repeatable) {
            parsed.lists.set(spec.name, [...(parsed.lists.get(spec.name) ?? []), value]);
            continue;
        }
        if (parsed.values.has(spec.name)) {
            throw usageError(`${spec.name} may only be given once`);
        }
        parsed.values.set(spec.name, value);
    }

    if (unknown.length > 0) {
        const valid = specs.map((s) => s.name).join(", ") || "(none)";
        const hints = unknown.flatMap((name) => {
            const refused = REFUSED[name];
            if (refused !== undefined) {
                return [refused];
            }
            if (name === "--all" && byName.has("--limit")) {
                return ["--all is not supported here; use --limit 100 instead"];
            }
            const renamed = RENAMED[name];
            if (renamed === "--json") {
                return [`${name} is not supported; add --json for JSON output`];
            }
            if (renamed !== undefined && byName.has(renamed)) {
                return [`${name} is not supported here; use ${renamed} instead`];
            }
            return [];
        });
        throw usageError(`unknown flag${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")} for \`${command}\``, [
            ...hints,
            `valid flags for \`${command}\`: ${valid} (--help and --json always allowed)`,
        ]);
    }
    return parsed;
}

export function flag(parsed: ParsedArgs, name: string): string | undefined {
    return parsed.values.get(name);
}

export function flags(parsed: ParsedArgs, name: string): string[] {
    return [...(parsed.lists.get(name) ?? [])];
}

export function requireFlag(parsed: ParsedArgs, name: string, usage: string): string {
    const value = flag(parsed, name);
    if (value === undefined) {
        throw usageError(`${name} is required`, [`usage: ${usage}`]);
    }
    return value;
}

export function bool(parsed: ParsedArgs, name: string): boolean {
    return parsed.bools.has(name);
}

export function intFlag(
    parsed: ParsedArgs,
    name: string,
    fallback: number,
    range: { min: number; max: number },
): number {
    const raw = flag(parsed, name);
    if (raw === undefined) {
        return fallback;
    }
    if (!/^\d+$/.test(raw)) {
        throw usageError(`${name} must be a whole number, got '${raw}'`);
    }
    const value = Number(raw);
    if (value < range.min || value > range.max) {
        throw usageError(`${name} must be between ${range.min} and ${range.max}, got ${value}`);
    }
    return value;
}

export function enumFlag<T extends string>(
    parsed: ParsedArgs,
    name: string,
    allowed: readonly T[],
    fallback?: T,
): T | undefined {
    const raw = flag(parsed, name);
    if (raw === undefined) {
        return fallback;
    }
    const normalized = raw.toLowerCase() as T;
    if (!allowed.includes(normalized)) {
        throw usageError(`invalid value '${raw}' for ${name}`, [`allowed values: ${allowed.join(", ")}`]);
    }
    return normalized;
}

export function expectPositionals(parsed: ParsedArgs, min: number, max: number, usage: string): string[] {
    const count = parsed.positionals.length;
    if (count < min) {
        throw usageError("missing argument", [`usage: ${usage}`]);
    }
    if (count > max) {
        throw usageError(`unexpected argument '${parsed.positionals[max] ?? ""}'`, [`usage: ${usage}`]);
    }
    return parsed.positionals;
}

export function parseFieldsFlag(parsed: ParsedArgs, available: readonly string[]): string[] {
    const raw = flag(parsed, "--fields");
    if (raw === undefined) {
        return [];
    }
    if (bool(parsed, "--full")) {
        throw usageError("--fields cannot be combined with --full");
    }
    const requested = raw
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
    if (requested.length === 0) {
        throw usageError("--fields requires at least one field name", [`available fields: ${available.join(", ")}`]);
    }
    const invalid = requested.filter((field) => !available.includes(field));
    if (invalid.length > 0) {
        throw usageError(`unknown field${invalid.length > 1 ? "s" : ""}: ${invalid.join(", ")}`, [
            `available fields: ${available.join(", ")}`,
        ]);
    }
    return [...new Set(requested)];
}
