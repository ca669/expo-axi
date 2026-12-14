import { describe, expect, it } from "vitest";
import { setLogFetcherForTests } from "../src/runner.js";
import { mockRunner, run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("EAS Cloud commands", () => {
    it("lists builds with pre-computed status summary and supports --json", async () => {
        mockRunner(({ tool, args }) => {
            expect(tool).toBe("eas");
            expect(args).toContain("build:list");
            return Promise.resolve({
                stdout: JSON.stringify([
                    {
                        id: "b-1",
                        platform: "IOS",
                        status: "FINISHED",
                        buildProfile: "production",
                        createdAt: "2026-12-14T16:10:00.000Z",
                        sdkVersion: "52.0.0",
                    },
                    {
                        id: "b-2",
                        platform: "ANDROID",
                        status: "ERRORED",
                        buildProfile: "preview",
                        createdAt: "2026-12-14T15:00:00.000Z",
                        sdkVersion: "52.0.0",
                    },
                ]),
                stderr: "",
                exitCode: 0,
            });
        });

        const toon = await run(["build", "list", "--fields", "sdkVersion", "--cwd", box.projectDir]);
        expect(toon.exitCode).toBe(0);
        expect(toon.stdout).toContain("1 errored; 1 finished");
        expect(toon.stdout).toContain("build logs <build-id>");

        const asJson = await run(["build", "list", "--json", "--cwd", box.projectDir]);
        expect(asJson.exitCode).toBe(0);
        const parsed = JSON.parse(asJson.stdout) as { count: number; builds: { id: string }[] };
        expect(parsed.count).toBe(2);
        expect(parsed.builds[0]?.id).toBe("b-1");
    });

    it("extracts failing phase and error highlights from EAS build JSONL logs", async () => {
        mockRunner(({ args }) => {
            expect(args[0]).toBe("build:view");
            return Promise.resolve({
                stdout: JSON.stringify({
                    id: "b-err",
                    platform: "IOS",
                    status: "ERRORED",
                    error: {
                        message:
                            "Unknown error. See logs of the Configure expo-updates build phase for more information.",
                    },
                    logFiles: ["https://logs.expo.dev/build-err.jsonl"],
                }),
                stderr: "",
                exitCode: 0,
            });
        });
        setLogFetcherForTests(() =>
            Promise.resolve(
                [
                    JSON.stringify({ phase: "INSTALL_DEPENDENCIES", level: "info", msg: "npm ci complete" }),
                    JSON.stringify({
                        phase: "CONFIGURE_EXPO_UPDATES",
                        level: "info",
                        msg: "Runtime version mismatch:\n- local: abc\n- eas: def",
                    }),
                    JSON.stringify({ phase: "FAIL_BUILD", level: "error", msg: "Build failed" }),
                ].join("\n"),
            ),
        );

        const { stdout, exitCode } = await run(["build", "logs", "b-err", "--cwd", box.projectDir]);
        expect(exitCode).toBe(0);
        expect(stdout).toContain("selected_phase: CONFIGURE_EXPO_UPDATES");
        expect(stdout).toContain("Runtime version mismatch:");
    });

    it("previews build create and handles idempotent build cancel", async () => {
        mockRunner(({ args }) => {
            if (args[0] === "build:view") {
                return Promise.resolve({
                    stdout: JSON.stringify({ id: "b-done", platform: "IOS", status: "FINISHED" }),
                    stderr: "",
                    exitCode: 0,
                });
            }
            return Promise.resolve({ stdout: "{}", stderr: "", exitCode: 0 });
        });

        const preview = await run([
            "build",
            "create",
            "--platform",
            "ios",
            "--profile",
            "preview",
            "--cwd",
            box.projectDir,
        ]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("NOT executed - add --confirm");
        expect(preview.stdout).toContain("distribution: internal");
        expect(preview.stdout).toContain("channel: preview");

        const noopCancel = await run(["build", "cancel", "b-done", "--cwd", box.projectDir]);
        expect(noopCancel.exitCode).toBe(0);
        expect(noopCancel.stdout).toContain("already finished (no-op)");
    });

    it("warns about impacted channels when previewing update publish", async () => {
        mockRunner(({ args }) => {
            if (args[0] === "channel:list") {
                return Promise.resolve({
                    stdout: JSON.stringify({
                        currentPage: [{ name: "production", branches: [{ name: "main" }] }],
                    }),
                    stderr: "",
                    exitCode: 0,
                });
            }
            return Promise.resolve({ stdout: "[]", stderr: "", exitCode: 0 });
        });

        const preview = await run([
            "update",
            "publish",
            "--branch",
            "main",
            "--message",
            "Hotfix crash",
            "--cwd",
            box.projectDir,
        ]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("impacted_channels: production");
        expect(preview.stdout).toContain("NOT executed - add --confirm");
    });

    it("handles idempotent channel point and branch create/delete", async () => {
        mockRunner(({ args }) => {
            if (args[0] === "channel:view") {
                return Promise.resolve({
                    stdout: JSON.stringify({ name: "production", branches: [{ name: "main" }] }),
                    stderr: "",
                    exitCode: 0,
                });
            }
            if (args[0] === "branch:view" && args[1] === "existing") {
                return Promise.resolve({
                    stdout: JSON.stringify({ id: "br-1", name: "existing" }),
                    stderr: "",
                    exitCode: 0,
                });
            }
            if (args[0] === "branch:view" && args[1] === "missing") {
                return Promise.resolve({ stdout: "", stderr: "Branch not found", exitCode: 1 });
            }
            return Promise.resolve({ stdout: "{}", stderr: "", exitCode: 0 });
        });

        const chNoop = await run(["channel", "point", "production", "--branch", "main", "--cwd", box.projectDir]);
        expect(chNoop.exitCode).toBe(0);
        expect(chNoop.stdout).toContain("(no-op)");

        const brCreateNoop = await run(["branch", "create", "existing", "--cwd", box.projectDir]);
        expect(brCreateNoop.exitCode).toBe(0);
        expect(brCreateNoop.stdout).toContain("already exists (no-op)");

        const brDeleteNoop = await run(["branch", "delete", "missing", "--cwd", box.projectDir]);
        expect(brDeleteNoop.exitCode).toBe(0);
        expect(brDeleteNoop.stdout).toContain("does not exist (no-op)");
    });

    it("validates submit create mutually exclusive --id and --latest", async () => {
        const bad = await run([
            "submit",
            "create",
            "--platform",
            "ios",
            "--id",
            "b-1",
            "--latest",
            "--cwd",
            box.projectDir,
        ]);
        expect(bad.exitCode).toBe(2);
        expect(bad.stdout).toContain("exactly one of --id <build-id> or --latest");

        const preview = await run(["submit", "create", "--platform", "android", "--latest", "--cwd", box.projectDir]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("Google Play Console");
        expect(preview.stdout).toContain("NOT executed - add --confirm");
    });
});
