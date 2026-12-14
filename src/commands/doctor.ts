import { bool, CWD_FLAG, expectPositionals, flag, FULL_FLAG, parseArgs } from "../args.js";
import { resolveProjectDir } from "../project.js";
import { block, helpBlock, out, truncate } from "../render.js";
import { runCli, stripAnsi } from "../runner.js";
import { cwdSuffix } from "../write.js";

export const DOCTOR_HELP = `usage: expo-axi doctor [--full] [--cwd <dir>]
flags[2]:
  --full (show all passing checks and untruncated failure details), --cwd <dir>
notes:
  Runs expo-doctor non-interactively and summarizes passed/failed checks in TOON.
  By default only failing checks are expanded so passing output does not waste tokens.
examples[2]:
  expo-axi doctor
  expo-axi doctor --full
`;

export interface DoctorCheck {
    name: string;
    status: "pass" | "fail";
    detail: string;
}

export function parseDoctorOutput(raw: string): DoctorCheck[] {
    const cleaned = stripAnsi(raw);
    const lines = cleaned.split(/\r?\n/);
    const checks: DoctorCheck[] = [];
    let current: DoctorCheck | undefined;

    for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed === "") {
            continue;
        }
        const passMatch = /^(?:✔|✓|\[PASS\])\s+(.+)$/i.exec(trimmed);
        if (passMatch !== null) {
            current = { name: (passMatch[1] ?? "").trim(), status: "pass", detail: "" };
            checks.push(current);
            continue;
        }
        const failMatch = /^(?:✖|✗|×|\[FAIL\])\s+(.+)$/i.exec(trimmed);
        if (failMatch !== null) {
            current = { name: (failMatch[1] ?? "").trim(), status: "fail", detail: "" };
            checks.push(current);
            continue;
        }
        if (/^\d+\/\d+\s+checks?\s+passed/i.test(trimmed) || /^running\s+\d+\s+checks/i.test(trimmed)) {
            current = undefined;
            continue;
        }
        if (current?.status === "fail") {
            current.detail = current.detail === "" ? trimmed : `${current.detail}\n${trimmed}`;
        }
    }
    return checks;
}

export async function doctorCommand(args: string[]): Promise<string> {
    const command = "expo-axi doctor";
    const parsed = parseArgs(args, [FULL_FLAG, CWD_FLAG], command);
    expectPositionals(parsed, 0, 0, `${command} [--full] [--cwd <dir>]`);
    const explicitCwd = flag(parsed, "--cwd");
    const cwd = resolveProjectDir(explicitCwd);
    const full = bool(parsed, "--full");
    const suffix = cwdSuffix(explicitCwd);

    const result = await runCli({
        tool: "expo-doctor",
        args: [],
        cwd,
        allowNonZero: true,
    });
    const combined = stripAnsi(`${result.stdout}\n${result.stderr}`).trim();
    const checks = parseDoctorOutput(combined);

    if (checks.length === 0) {
        const status = result.exitCode === 0 ? "passed" : "failed";
        const outputText = full ? combined : truncate(combined, 1000);
        const wasTruncated = !full && combined.length > 1000;
        return out(
            block({
                doctor: {
                    status,
                    output: outputText || "(no output)",
                },
            }),
            wasTruncated ? helpBlock([`Run \`expo-axi doctor --full${suffix}\` for complete output`]) : undefined,
        );
    }

    const passed = checks.filter((item) => item.status === "pass");
    const failed = checks.filter((item) => item.status === "fail");
    const summary = `${passed.length} passed; ${failed.length} failed`;

    if (failed.length === 0 && !full) {
        return out(
            block({
                doctor: {
                    status: "healthy",
                    summary,
                    failures: "0 failing checks",
                },
            }),
            helpBlock([`Run \`expo-axi doctor --full${suffix}\` to list all ${passed.length} passing checks`]),
        );
    }

    const shownChecks = full ? checks : failed;
    const truncated = !full && shownChecks.some((item) => item.detail.length > 400);
    const rows = shownChecks.map((item) => {
        const detail = full ? item.detail : truncate(item.detail, 400);
        return {
            name: item.name,
            status: item.status,
            detail: detail || "-",
        };
    });

    const help: string[] = [];
    if (truncated || (!full && passed.length > 0)) {
        help.push(`Run \`expo-axi doctor --full${suffix}\` for all checks and full details`);
    }
    if (failed.length > 0) {
        help.push(`Run \`expo-axi deps check${suffix}\` to inspect SDK package compatibility`);
    }

    return out(
        block({
            doctor: {
                status: failed.length === 0 ? "healthy" : "issues found",
                summary,
            },
            checks: rows,
        }),
        helpBlock(help),
    );
}
