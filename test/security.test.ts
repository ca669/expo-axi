import { describe, expect, it } from "vitest";
import { setEnvStdinForTests } from "../src/commands/env.js";
import { mockRunner, run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("secret safety and read-only guardrails", () => {
    it("never prints env variable values even when EAS JSON contains them", async () => {
        mockRunner(({ args }) => {
            expect(args[0]).toBe("env:list");
            return Promise.resolve({
                stdout: JSON.stringify([
                    {
                        name: "STRIPE_SECRET_KEY",
                        value: "sk_live_SHOULD_NEVER_APPEAR",
                        environments: ["production"],
                        visibility: "SECRET",
                        scope: "PROJECT",
                        updatedAt: "2026-12-14T10:00:00.000Z",
                    },
                ]),
                stderr: "",
                exitCode: 0,
            });
        });

        const res = await run(["env", "list", "--environment", "production", "--cwd", box.projectDir]);
        expect(res.exitCode).toBe(0);
        expect(res.stdout).toContain("STRIPE_SECRET_KEY");
        expect(res.stdout).toContain("metadata only; values are never printed");
        expect(res.stdout).not.toContain("sk_live_SHOULD_NEVER_APPEAR");
    });

    it("parses eas env:list --format long text output without ever printing values", async () => {
        mockRunner(({ args }) => {
            expect(args[0]).toBe("env:list");
            expect(args).toContain("--format");
            return Promise.resolve({
                stdout: [
                    "Environment: production",
                    "Variables for this project:",
                    "ID            id-1",
                    "Name          DATADOG_API_KEY",
                    "Value         *****",
                    "Scope         PROJECT",
                    "Visibility    SECRET",
                    "Environments  production, preview",
                    "Updated at    Jul 07 23:28:13",
                    "———",
                    "ID            id-2",
                    "Name          PUBLIC_URL",
                    "Value         https://should-not-be-echoed.example.com",
                    "Scope         PROJECT",
                    "Visibility    PUBLIC",
                    "Environments  production",
                    "Updated at    Sep 07 10:27:18",
                    "Environment: preview",
                    "ID            id-1",
                    "Name          DATADOG_API_KEY",
                    "Value         *****",
                    "Scope         PROJECT",
                    "Visibility    SECRET",
                    "Environments  production, preview",
                    "Updated at    Jul 07 23:28:13",
                ].join("\n"),
                stderr: "",
                exitCode: 0,
            });
        });

        const res = await run(["env", "list", "--cwd", box.projectDir]);
        expect(res.exitCode).toBe(0);
        expect(res.stdout).toContain("count: 2");
        expect(res.stdout).toContain("DATADOG_API_KEY");
        expect(res.stdout).toContain("PUBLIC_URL");
        expect(res.stdout).not.toContain("https://should-not-be-echoed.example.com");
    });

    it("reads secret value from stdin on env set --confirm without echoing it", async () => {
        let receivedValue = "";
        mockRunner(({ args }) => {
            const idx = args.indexOf("--value");
            receivedValue = idx >= 0 ? (args[idx + 1] ?? "") : "";
            return Promise.resolve({ stdout: "{}", stderr: "", exitCode: 0 });
        });
        setEnvStdinForTests({
            isTTY: false,
            read: () => Promise.resolve("super-secret-value\n"),
        });

        const res = await run([
            "env",
            "set",
            "API_SECRET",
            "--environment",
            "production",
            "--value-stdin",
            "--visibility",
            "secret",
            "--confirm",
            "--cwd",
            box.projectDir,
        ]);
        expect(res.exitCode).toBe(0);
        expect(receivedValue).toBe("super-secret-value");
        expect(res.stdout).toContain("result: set");
        expect(res.stdout).not.toContain("super-secret-value");
    });

    it("blocks all mutating commands and auth login in EXPO_AXI_READ_ONLY mode", async () => {
        process.env["EXPO_AXI_READ_ONLY"] = "1";
        const cases = [
            ["prebuild", "--cwd", box.projectDir],
            ["deps", "fix", "--cwd", box.projectDir],
            ["build", "create", "--platform", "ios", "--cwd", box.projectDir],
            ["update", "publish", "--branch", "main", "--message", "x", "--cwd", box.projectDir],
            ["env", "delete", "FOO", "--environment", "production", "--cwd", box.projectDir],
            ["auth", "login", "--cwd", box.projectDir],
            ["setup", "hooks"],
        ];

        for (const argv of cases) {
            const { stdout, exitCode } = await run(argv);
            expect(exitCode).toBe(1);
            expect(stdout).toContain("READ_ONLY");
        }
    });
});
