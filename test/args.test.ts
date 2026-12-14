import { describe, expect, it } from "vitest";
import { run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("strict flag validation", () => {
    it("rejects unknown flags loudly with exit 2 and valid flag list", async () => {
        const { stdout, exitCode } = await run(["build", "list", "--bogus", "--cwd", box.projectDir]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("VALIDATION_ERROR");
        expect(stdout).toContain("--bogus");
        expect(stdout).toContain("valid flags for `expo-axi build list`");
    });

    it("gives targeted hints for renamed and refused flags", async () => {
        const renamed = await run(["build", "list", "--max", "5", "--cwd", box.projectDir]);
        expect(renamed.exitCode).toBe(2);
        expect(renamed.stdout).toContain("use --limit instead");

        const refused = await run(["prebuild", "--yes", "--cwd", box.projectDir]);
        expect(refused.exitCode).toBe(2);
        expect(refused.stdout).toContain("use --confirm");

        const refusedValue = await run([
            "env",
            "set",
            "API_KEY",
            "--environment",
            "production",
            "--value",
            "super-secret",
            "--cwd",
            box.projectDir,
        ]);
        expect(refusedValue.exitCode).toBe(2);
        expect(refusedValue.stdout).toContain("--value-stdin");
        expect(refusedValue.stdout).not.toContain("super-secret");
    });

    it("rejects --fields combined with --full", async () => {
        const { stdout, exitCode } = await run([
            "build",
            "list",
            "--fields",
            "sdkVersion",
            "--full",
            "--cwd",
            box.projectDir,
        ]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("--fields cannot be combined with --full");
    });

    it("supports -h on subcommands", async () => {
        const { stdout, exitCode } = await run(["build", "-h"]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("usage: expo-axi build");
    });
});
