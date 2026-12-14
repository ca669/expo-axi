import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setSetupSeamsForTests } from "../src/commands/setup.js";
import { fetchBuildLog } from "../src/runner.js";
import { mockRunner, run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("error classification, auth, and command edge cases", () => {
    it("classifies authentication failures as AUTH_REQUIRED with actionable help", async () => {
        mockRunner(() => Promise.resolve({ stdout: "", stderr: "An Expo user account is required", exitCode: 1 }));
        const res = await run(["build", "list", "--cwd", box.projectDir]);
        expect(res.exitCode).toBe(1);
        expect(res.stdout).toContain("AUTH_REQUIRED");
        expect(res.stdout).toContain("expo-axi auth login");
    });

    it("refuses downloading build logs from untrusted or non-HTTPS hosts", async () => {
        await expect(fetchBuildLog("http://logs.expo.dev/build.jsonl")).rejects.toThrow(/untrusted URL host/);
        await expect(fetchBuildLog("https://evil.example.com/build.jsonl")).rejects.toThrow(/untrusted URL host/);
    });

    it("reports auth status with EXPO_TOKEN and unauthenticated states without leaking tokens", async () => {
        process.env["EXPO_TOKEN"] = "expo_secret_token_never_print";
        mockRunner(({ args }) => {
            expect(args[0]).toBe("whoami");
            return Promise.resolve({ stdout: "ci-bot\n", stderr: "", exitCode: 0 });
        });
        const loggedIn = await run(["auth", "status", "--cwd", box.projectDir]);
        expect(loggedIn.exitCode).toBe(0);
        expect(loggedIn.stdout).toContain("authenticated: true");
        expect(loggedIn.stdout).toContain("user: ci-bot");
        expect(loggedIn.stdout).toContain("EXPO_TOKEN env");
        expect(loggedIn.stdout).not.toContain("expo_secret_token_never_print");

        delete process.env["EXPO_TOKEN"];
        mockRunner(() => Promise.resolve({ stdout: "", stderr: "Not logged in", exitCode: 1 }));
        const loggedOut = await run(["auth", "status", "--cwd", box.projectDir]);
        expect(loggedOut.exitCode).toBe(0);
        expect(loggedOut.stdout).toContain("authenticated: false");
    });

    it("unwraps EAS channel:view currentPage object and updateBranches", async () => {
        mockRunner(({ args }) => {
            expect(args[0]).toBe("channel:view");
            return Promise.resolve({
                stdout: JSON.stringify({
                    currentPage: {
                        id: "ch-1",
                        name: "production",
                        branchMapping: '{"data":[{"branchId":"br-1"}]}',
                        updateBranches: [{ id: "br-1", name: "main" }],
                    },
                }),
                stderr: "",
                exitCode: 0,
            });
        });

        const show = await run(["channel", "show", "production", "--cwd", box.projectDir]);
        expect(show.exitCode).toBe(0);
        expect(show.stdout).toContain("branches: main");

        const noop = await run(["channel", "point", "production", "--branch", "main", "--cwd", box.projectDir]);
        expect(noop.exitCode).toBe(0);
        expect(noop.stdout).toContain("already pointed at branch 'main' (no-op)");
    });

    it("extracts nested runtime.version in branch list and branch show", async () => {
        mockRunner(({ args }) => {
            if (args[0] === "branch:list") {
                return Promise.resolve({
                    stdout: JSON.stringify([
                        {
                            id: "br-1",
                            name: "stage",
                            updates: [
                                {
                                    createdAt: "2026-12-14T13:34:00.000Z",
                                    runtime: { version: "rt-hash-123" },
                                },
                            ],
                        },
                    ]),
                    stderr: "",
                    exitCode: 0,
                });
            }
            return Promise.resolve({
                stdout: JSON.stringify({
                    id: "br-1",
                    name: "stage",
                    updates: [
                        {
                            group: "grp-1",
                            message: "CI update",
                            createdAt: "2026-12-14T13:34:00.000Z",
                            runtime: { version: "rt-hash-123" },
                        },
                    ],
                }),
                stderr: "",
                exitCode: 0,
            });
        });

        const list = await run(["branch", "list", "--cwd", box.projectDir]);
        expect(list.exitCode).toBe(0);
        expect(list.stdout).toContain("rt-hash-123");

        const show = await run(["branch", "show", "stage", "--cwd", box.projectDir]);
        expect(show.exitCode).toBe(0);
        expect(show.stdout).toContain("rt-hash-123");
        expect(show.stdout).toContain("grp-1");
    });

    it("refuses corrupt hook JSON without writing and skips unmanaged OpenCode plugins", async () => {
        const fakeBin = join(box.dir, "node_modules", "expo-axi", "dist", "bin", "expo-axi.js");
        mkdirSync(join(box.dir, "node_modules", "expo-axi", "dist", "bin"), { recursive: true });
        writeFileSync(fakeBin, "#!/usr/bin/env node\n", "utf-8");

        setSetupSeamsForTests({
            homeDir: box.homeDir,
            projectDir: box.projectDir,
            execPath: fakeBin,
        });

        // Corrupt Claude settings should abort before writing anything.
        mkdirSync(join(box.projectDir, ".claude"), { recursive: true });
        writeFileSync(join(box.projectDir, ".claude", "settings.json"), "{ not json", "utf-8");
        const failed = await run(["setup", "hooks", "--confirm"]);
        expect(failed.exitCode).toBe(1);
        expect(failed.stdout).toContain("SETUP_ERROR");
        expect(failed.stdout).toContain("nothing was written");

        // Fix Claude settings, place an unmanaged OpenCode plugin, and verify it stays untouched.
        writeFileSync(join(box.projectDir, ".claude", "settings.json"), "{}", "utf-8");
        const unmanagedPath = join(box.projectDir, ".opencode", "plugins", "axi-expo-axi.js");
        mkdirSync(join(box.projectDir, ".opencode", "plugins"), { recursive: true });
        writeFileSync(unmanagedPath, "// custom user plugin\n", "utf-8");

        const ok = await run(["setup", "hooks", "--confirm"]);
        expect(ok.exitCode).toBe(0);
        expect(ok.stdout).toContain("skipped (unmanaged file)");
        expect(readFileSync(unmanagedPath, "utf-8")).toBe("// custom user plugin\n");
    });
});
