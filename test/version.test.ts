import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { tryFastPath } from "axi-sdk-js/fast-path";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";
import { run, useSandbox } from "./helpers.js";

useSandbox();

describe("version and top-level help", () => {
    it("matches package.json version", () => {
        const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "..", "package.json"), "utf-8")) as {
            version: string;
        };
        expect(VERSION).toBe(pkg.version);
    });

    it.each(["-v", "-V", "--version"])("fast path matches full CLI output for %s", async (flag) => {
        let fast = "";
        const handled = tryFastPath([flag], {
            version: VERSION,
            stdout: {
                write: (chunk: string) => {
                    fast += chunk;
                    return true;
                },
            },
        });
        expect(handled).toBe(true);
        expect(fast).toBe(`${VERSION}\n`);
        const full = await run([flag]);
        expect(full.stdout).toBe(fast);
        expect(full.exitCode).toBe(0);
    });

    it("lists every command in top-level --help and -h", async () => {
        for (const flag of ["--help", "-h"]) {
            const { stdout, exitCode } = await run([flag]);
            expect(exitCode).toBe(0);
            for (const cmd of [
                "config",
                "doctor",
                "deps",
                "prebuild",
                "build",
                "update",
                "channel",
                "branch",
                "submit",
                "env",
                "auth",
                "setup",
                "self-update",
            ]) {
                expect(stdout).toContain(cmd);
            }
        }
    });

    it("rejects unknown commands with exit code 2", async () => {
        const { stdout, exitCode } = await run(["does-not-exist"]);
        expect(exitCode).toBe(2);
        expect(stdout).toContain("VALIDATION_ERROR");
        expect(stdout).toContain("expo-axi --help");
    });

    it("keeps compiled --version on the fast path relative to bare node startup", () => {
        const binPath = join(import.meta.dirname, "..", "dist", "bin", "expo-axi.js");
        if (!existsSync(binPath)) {
            return;
        }
        const medianMs = (args: string[]): number => {
            const samples: number[] = [];
            for (let i = 0; i < 3; i++) {
                const start = performance.now();
                execFileSync(process.execPath, args, { encoding: "utf-8" });
                samples.push(performance.now() - start);
            }
            samples.sort((a, b) => a - b);
            return samples[1] ?? samples[0] ?? 0;
        };

        const floorMs = medianMs(["-e", "console.log(1)"]);
        const versionOutput = execFileSync(process.execPath, [binPath, "--version"], { encoding: "utf-8" });
        expect(versionOutput).toBe(`${VERSION}\n`);
        const versionMs = medianMs([binPath, "--version"]);
        // Fast path should stay close to bare Node startup (never pulling in the full CLI graph).
        expect(versionMs).toBeLessThan(Math.max(floorMs * 3, floorMs + 80));
    });
});
