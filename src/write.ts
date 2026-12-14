import type { FlagSpec } from "./args.js";
import { block, helpBlock, type Json, out, shellQuote } from "./render.js";

export const CONFIRM_FLAG: FlagSpec = { name: "--confirm", boolean: true };

/** Append `--cwd <dir>` to suggested commands when the user explicitly scoped a directory. */
export function cwdSuffix(explicitCwd: string | undefined): string {
    if (explicitCwd === undefined) {
        return "";
    }
    return ` --cwd ${shellQuote(explicitCwd)}`;
}

/** Standard preview block emitted by every write command when `--confirm` is omitted. */
export function renderPreview(details: Json, confirmCommand: string): string {
    return out(
        block({
            preview: {
                ...details,
                result: "NOT executed - add --confirm",
            },
        }),
        helpBlock([`Run \`${confirmCommand}\` to execute`]),
    );
}

/** Standard idempotent no-op response (exit 0). */
export function renderNoop(key: string, details: Json, reason: string, suggestions: readonly string[] = []): string {
    return out(
        block({
            [key]: {
                ...details,
                result: `${reason} (no-op)`,
            },
        }),
        helpBlock(suggestions),
    );
}
