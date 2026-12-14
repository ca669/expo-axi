import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { setLatestVersionOptionsForTests } from "../src/commands/self-update.js";
import { setSetupSeamsForTests } from "../src/commands/setup.js";
import { createSkillMarkdown, MAX_SKILL_MARKDOWN_CHARS } from "../src/skill.js";
import { VERSION } from "../src/version.js";
import { run, useSandbox } from "./helpers.js";

const box = useSandbox();

describe("setup hooks, self-update, and skill", () => {
    it("previews, installs, idempotently repeats, and removes SessionStart hooks", async () => {
        const fakeBin = join(box.dir, "node_modules", "expo-axi", "dist", "bin", "expo-axi.js");
        mkdirSync(join(box.dir, "node_modules", "expo-axi", "dist", "bin"), { recursive: true });
        writeFileSync(fakeBin, "#!/usr/bin/env node\n", "utf-8");

        setSetupSeamsForTests({
            homeDir: box.homeDir,
            projectDir: box.projectDir,
            execPath: fakeBin,
        });

        const preview = await run(["setup", "hooks"]);
        expect(preview.exitCode).toBe(0);
        expect(preview.stdout).toContain("NOT executed - add --confirm");
        expect(existsSync(join(box.projectDir, ".claude", "settings.json"))).toBe(false);

        const installed = await run(["setup", "hooks", "--confirm"]);
        expect(installed.exitCode).toBe(0);
        expect(installed.stdout).toContain("result: installed");
        expect(existsSync(join(box.projectDir, ".claude", "settings.json"))).toBe(true);
        expect(existsSync(join(box.projectDir, ".codex", "hooks.json"))).toBe(true);
        expect(existsSync(join(box.projectDir, ".opencode", "plugins", "axi-expo-axi.js"))).toBe(true);

        const repeat = await run(["setup", "hooks", "--confirm"]);
        expect(repeat.exitCode).toBe(0);
        expect(repeat.stdout).toContain("already installed (no-op)");

        const removed = await run(["setup", "hooks", "--remove", "--confirm"]);
        expect(removed.exitCode).toBe(0);
        expect(removed.stdout).toContain("result: removed");
    });

    it("refuses setup hooks in the home directory", async () => {
        setSetupSeamsForTests({
            homeDir: box.homeDir,
            projectDir: box.homeDir,
            execPath: join(box.dir, "dist", "bin", "expo-axi.js"),
        });
        const res = await run(["setup", "hooks"]);
        expect(res.exitCode).toBe(2);
        expect(res.stdout).toContain("not your home directory");
    });

    it("reports version status in self-update without installing", async () => {
        setLatestVersionOptionsForTests({
            fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ version: VERSION }), { status: 200 })),
        });
        const upToDate = await run(["self-update"]);
        expect(upToDate.exitCode).toBe(0);
        expect(upToDate.stdout).toContain("up to date");

        setLatestVersionOptionsForTests({
            fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 })),
        });
        const newer = await run(["self-update", "--check"]);
        expect(newer.exitCode).toBe(0);
        expect(newer.stdout).toContain("update available");
        expect(newer.stdout).toContain("npm install -g expo-axi@9.9.9");
    });

    it("keeps SKILL.md under the char cap and fresh", () => {
        const expected = createSkillMarkdown();
        expect(expected.length).toBeLessThanOrEqual(MAX_SKILL_MARKDOWN_CHARS);
        const skillPath = join(import.meta.dirname, "..", "skills", "expo-axi", "SKILL.md");
        if (existsSync(skillPath)) {
            expect(readFileSync(skillPath, "utf-8")).toBe(expected);
        }
    });
});
