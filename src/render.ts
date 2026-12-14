import { decode, encode } from "@toon-format/toon";

export type Json = Record<string, unknown>;

/** Encode one structured block as TOON. */
export function block(value: Json): string {
    return encode(value);
}

/** Next-step suggestions, one per line for clean TOON list rendering. */
export function helpBlock(lines: readonly string[]): string {
    if (lines.length === 0) {
        return "";
    }
    return `help[${lines.length}]:\n${lines.map((line) => `  - ${listItem(line)}`).join("\n")}`;
}

function listItem(line: string): string {
    try {
        const decoded = obj(decode(`x[1]:\n  - ${line}`, { strict: true }));
        if (arr(decoded["x"])[0] === line) {
            return line;
        }
    } catch {
        // Falls through to quoting.
    }
    const escaped = line
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\n/g, "\\n")
        .replace(/\r/g, "\\r")
        .replace(/\t/g, "\\t");
    return `"${escaped}"`;
}

/** Join non-empty blocks into one stdout payload. */
export function out(...blocks: (string | undefined)[]): string {
    return blocks.filter((item): item is string => Boolean(item)).join("\n");
}

/** `--json` payload: decodes TOON output back into structured JSON; plain help falls back to `{ text }`. */
export function toJson(toon: string): string {
    let value: unknown;
    try {
        value = decode(toon, { strict: true });
    } catch {
        value = { text: toon.trimEnd() };
    }
    return `${JSON.stringify(value, null, 2)}\n`;
}

const SHELL_SAFE = /^[\w@%+=:,./-]+$/;

/** POSIX single-quoting so suggested commands paste back into a shell unchanged. */
export function shellQuote(value: string): string {
    if (SHELL_SAFE.test(value)) {
        return value;
    }
    return `'${value.replace(/'/g, "'\\''")}'`;
}

export function renderErrorOutput(message: string, code: string, suggestions: readonly string[]): string {
    return out(block({ error: message, code }), helpBlock(suggestions));
}

export function countLine(shown: number, total: number): number | string {
    if (total === shown) {
        return shown;
    }
    return `${shown} of ${total} total`;
}

const MAX_STRING = 1000;

export function truncate(text: string, limit = MAX_STRING): string {
    if (text.length <= limit) {
        return text;
    }
    return `${text.slice(0, limit).trimEnd()}... (truncated, ${text.length} chars total)`;
}

export function hasLongString(value: unknown, limit = MAX_STRING): boolean {
    if (typeof value === "string") {
        return value.length > limit;
    }
    if (Array.isArray(value)) {
        return value.some((item) => hasLongString(item, limit));
    }
    if (value !== null && typeof value === "object") {
        return Object.values(value).some((item) => hasLongString(item, limit));
    }
    return false;
}

export function truncateDeep(value: unknown, limit = MAX_STRING): unknown {
    if (typeof value === "string") {
        return truncate(value, limit);
    }
    if (Array.isArray(value)) {
        return value.map((item) => truncateDeep(item, limit));
    }
    if (value !== null && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, truncateDeep(v, limit)]));
    }
    return value;
}

const SECRET_KEY_PATTERN =
    /(secret|token|password|passwd|private[_-]?key|api[_-]?key|auth[_-]?key|client[_-]?secret|dsn|credential)/i;

/** Recursively redacts values whose keys look like secrets so configs never leak credentials. */
export function redactSecrets(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map((item) => redactSecrets(item));
    }
    if (value !== null && typeof value === "object") {
        const result: Json = {};
        for (const [key, entry] of Object.entries(value)) {
            if (SECRET_KEY_PATTERN.test(key) && typeof entry === "string" && entry.length > 0) {
                result[key] = "[REDACTED]";
            } else {
                result[key] = redactSecrets(entry);
            }
        }
        return result;
    }
    return value;
}

export function obj(value: unknown): Json {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return {};
    }
    return Object.fromEntries(Object.entries(value));
}

export function arr(value: unknown): unknown[] {
    if (!Array.isArray(value)) {
        return [];
    }
    const items: unknown[] = value;
    return items;
}

export function str(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    return "";
}

export function num(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }
    return undefined;
}

export function boolVal(value: unknown): boolean | undefined {
    if (typeof value === "boolean") {
        return value;
    }
    return undefined;
}

export function dig(value: unknown, ...path: string[]): unknown {
    let current = value;
    for (const key of path) {
        current = obj(current)[key];
    }
    return current;
}

export function orDash(value: unknown): string {
    const text = typeof value === "number" || typeof value === "boolean" ? String(value) : str(value);
    if (text === "") {
        return "-";
    }
    return text;
}

/** "3 finished; 1 errored" from a list of status strings, most frequent first. */
export function tally(values: readonly string[]): string {
    const counts = new Map<string, number>();
    for (const value of values) {
        const key = value || "unknown";
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([value, count]) => `${count} ${value}`)
        .join("; ");
}

/** ISO timestamp trimmed to minute precision (`2026-12-14 17:30Z`) for compact list rows. */
export function shortDate(iso: string): string {
    if (iso === "") {
        return "-";
    }
    const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
    if (match === null) {
        return iso;
    }
    return `${match[1] ?? ""} ${match[2] ?? ""}Z`;
}
