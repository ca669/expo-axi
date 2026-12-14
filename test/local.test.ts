import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mockRunner, run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("local Expo commands", () => {
    it("renders live home overview cleanly even when eas is logged out", async () => {
        mockRunner(({ tool, args }) => {
            if (tool === "eas" && args[0] === "whoami") {
                return Promise.resolve({ stdout: "", stderr: "Not logged in", exitCode: 1 });
            }
            return Promise.resolve({ stdout: "[]", stderr: "", exitCode: 0 });
        });

        const { stdout, exitCode } = await run(["--cwd", box.projectDir]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("Demo Mobile");
        expect(stdout).toContain("not logged in");
        expect(stdout).toContain("profiles: development, preview, production");
    });

    it("summarizes expo config and redacts secret keys even with --full", async () => {
        mockRunner(({ tool, args }) => {
            expect(tool).toBe("expo");
            expect(args).toEqual(["config", "--json", "--type", "public"]);
            return Promise.resolve({
                stdout: JSON.stringify({
                    name: "Demo Mobile",
                    slug: "demo-mobile",
                    version: "1.2.3",
                    sdkVersion: "52.0.0",
                    runtimeVersion: { policy: "appVersion" },
                    platforms: ["ios", "android"],
                    ios: { bundleIdentifier: "com.example.demo" },
                    android: { package: "com.example.demo" },
                    plugins: ["expo-router", ["expo-build-properties", { ios: {} }]],
                    extra: {
                        eas: { projectId: "proj-uuid-1234" },
                        sentryDsn: "https://secret@o123.ingest.sentry.io/1",
                        apiSecretKey: "sk_live_top_secret",
                    },
                }),
                stderr: "",
                exitCode: 0,
            });
        });

        const summary = await run(["config", "--cwd", box.projectDir]);
        expect(summary.exitCode).toBe(0);
        expect(summary.stdout).toContain("com.example.demo");
        expect(summary.stdout).toContain("policy:appVersion");
        expect(summary.stdout).toContain("expo-router");
        expect(summary.stdout).not.toContain("sk_live_top_secret");

        const full = await run(["config", "--full", "--cwd", box.projectDir]);
        expect(full.exitCode).toBe(0);
        expect(full.stdout).toContain("[REDACTED]");
        expect(full.stdout).not.toContain("sk_live_top_secret");
        expect(full.stdout).not.toContain("https://secret@o123.ingest.sentry.io/1");
    });

    it("parses expo-doctor output and expands only failures by default", async () => {
        mockRunner(({ tool }) => {
            expect(tool).toBe("expo-doctor");
            return Promise.resolve({
                stdout: [
                    "Running 3 checks on your project...",
                    "✔ Check Expo config for common issues",
                    "✔ Check package.json for common issues",
                    "✖ Check that packages match versions required by installed Expo SDK",
                    "The following packages should be updated for best compatibility:",
                    "expo-router@4.0.1 - expected version: ~4.0.15",
                    "2/3 checks passed. 1 check failed.",
                ].join("\n"),
                stderr: "",
                exitCode: 1,
            });
        });

        const compact = await run(["doctor", "--cwd", box.projectDir]);
        expect(compact.exitCode).toBe(0);
        expect(compact.stdout).toContain("2 passed; 1 failed");
        expect(compact.stdout).toContain("expo-router@4.0.1");
        expect(compact.stdout).not.toContain("Check Expo config for common issues");

        const full = await run(["doctor", "--full", "--cwd", box.projectDir]);
        expect(full.exitCode).toBe(0);
        expect(full.stdout).toContain("Check Expo config for common issues");
    });

    it("checks and fixes SDK dependencies with preview and idempotent no-op", async () => {
        let fixed = false;
        mockRunner(({ tool, args }) => {
            expect(tool).toBe("expo");
            if (args[1] === "--check") {
                if (fixed) {
                    return Promise.resolve({ stdout: "Dependencies are up to date", stderr: "", exitCode: 0 });
                }
                return Promise.resolve({
                    stdout: "expo-router@4.0.1 - expected version: ~4.0.15\n",
                    stderr: "",
                    exitCode: 1,
                });
            }
            if (args[1] === "--fix") {
                fixed = true;
                return Promise.resolve({ stdout: "Installed", stderr: "", exitCode: 0 });
            }
            return Promise.resolve({ stdout: "", stderr: "", exitCode: 0 });
        });

        const check = await run(["deps", "check", "--cwd", box.projectDir]);
        expect(check.exitCode).toBe(0);
        expect(check.stdout).toContain("expo-router");
        expect(check.stdout).toContain("~4.0.15");

        const preview = await run(["deps", "fix", "--cwd", box.projectDir]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("NOT executed - add --confirm");
        expect(fixed).toBe(false);

        const exec = await run(["deps", "fix", "--confirm", "--cwd", box.projectDir]);
        expect(exec.exitCode).toBe(0);
        expect(exec.stdout).toContain("updated");
        expect(fixed).toBe(true);

        const noop = await run(["deps", "fix", "--confirm", "--cwd", box.projectDir]);
        expect(noop.exitCode).toBe(0);
        expect(noop.stdout).toContain("(no-op)");
    });

    it("previews prebuild with existing native dirs and runs on --confirm", async () => {
        mkdirSync(join(box.projectDir, "ios"));
        let ran = false;
        mockRunner(({ tool, args }) => {
            expect(tool).toBe("expo");
            expect(args).toEqual(["prebuild", "--platform", "ios", "--clean", "--no-install"]);
            ran = true;
            return Promise.resolve({ stdout: "Done", stderr: "", exitCode: 0 });
        });

        const preview = await run([
            "prebuild",
            "--platform",
            "ios",
            "--clean",
            "--no-install",
            "--cwd",
            box.projectDir,
        ]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("ios/");
        expect(preview.stdout).toContain("NOT executed - add --confirm");
        expect(ran).toBe(false);

        const exec = await run([
            "prebuild",
            "--platform",
            "ios",
            "--clean",
            "--no-install",
            "--confirm",
            "--cwd",
            box.projectDir,
        ]);
        expect(exec.exitCode).toBe(0);
        expect(exec.stdout).toContain("completed");
        expect(ran).toBe(true);
    });
});
