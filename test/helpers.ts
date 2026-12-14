import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { main } from "../src/cli.js";
import { setEnvStdinForTests } from "../src/commands/env.js";
import { setLatestVersionOptionsForTests } from "../src/commands/self-update.js";
import { setSetupSeamsForTests } from "../src/commands/setup.js";
import { type CliRunner, setLogFetcherForTests, setRunnerForTests } from "../src/runner.js";

export interface RunResult {
    stdout: string;
    exitCode: number;
}

export async function run(argv: string[]): Promise<RunResult> {
    let stdout = "";
    const previousExitCode = process.exitCode;
    process.exitCode = 0;
    try {
        await main({
            argv,
            stdout: {
                write: (chunk: string) => {
                    stdout += chunk;
                    return true;
                },
            },
        });
        const exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;
        return { stdout, exitCode };
    } finally {
        process.exitCode = previousExitCode;
    }
}

export interface Sandbox {
    dir: string;
    homeDir: string;
    projectDir: string;
}

export function useSandbox(): Sandbox {
    const box: Sandbox = { dir: "", homeDir: "", projectDir: "" };
    const savedReadOnly = process.env["EXPO_AXI_READ_ONLY"];
    const savedToken = process.env["EXPO_TOKEN"];

    beforeEach(() => {
        box.dir = mkdtempSync(join(tmpdir(), "expo-axi-test-"));
        box.homeDir = join(box.dir, "home");
        box.projectDir = join(box.dir, "app");
        mkdirSync(box.homeDir, { recursive: true });
        mkdirSync(box.projectDir, { recursive: true });

        writeFileSync(
            join(box.projectDir, "package.json"),
            JSON.stringify({
                name: "demo-mobile",
                version: "1.2.3",
                dependencies: { expo: "~52.0.0", "react-native": "0.76.5" },
            }),
            "utf-8",
        );
        writeFileSync(
            join(box.projectDir, "app.json"),
            JSON.stringify({
                expo: {
                    name: "Demo Mobile",
                    slug: "demo-mobile",
                    version: "1.2.3",
                    extra: { eas: { projectId: "proj-uuid-1234" } },
                },
            }),
            "utf-8",
        );
        writeFileSync(
            join(box.projectDir, "eas.json"),
            JSON.stringify({
                build: {
                    development: { developmentClient: true, distribution: "internal" },
                    preview: { distribution: "internal", channel: "preview" },
                    production: { distribution: "store", channel: "production" },
                },
                submit: {
                    production: {},
                },
            }),
            "utf-8",
        );

        delete process.env["EXPO_AXI_READ_ONLY"];
        delete process.env["EXPO_TOKEN"];
    });

    afterEach(() => {
        setRunnerForTests(undefined);
        setLogFetcherForTests(undefined);
        setEnvStdinForTests(undefined);
        setSetupSeamsForTests(undefined);
        setLatestVersionOptionsForTests(undefined);
        if (savedReadOnly === undefined) {
            delete process.env["EXPO_AXI_READ_ONLY"];
        } else {
            process.env["EXPO_AXI_READ_ONLY"] = savedReadOnly;
        }
        if (savedToken === undefined) {
            delete process.env["EXPO_TOKEN"];
        } else {
            process.env["EXPO_TOKEN"] = savedToken;
        }
        rmSync(box.dir, { recursive: true, force: true });
    });

    return box;
}

export function mockRunner(fn: CliRunner): void {
    setRunnerForTests(fn);
}
