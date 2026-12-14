import { DESCRIPTION } from "./description.js";

export const SKILL_DESCRIPTION =
    "Operate Expo projects and EAS Cloud through the expo-axi CLI - resolved app config, expo-doctor, SDK dependency checks, prebuild, EAS builds and log error extraction, OTA updates, channels, branches, store submissions, and env metadata, with writes that preview until --confirm. Use whenever a task touches Expo, EAS, app.json/app.config, eas.json, or React Native builds and OTA updates.";

export const SKILL_AUTHOR = "Pascal Misler";

export const MAX_SKILL_MARKDOWN_CHARS = 2500;

/**
 * Installable SKILL.md: a concise discovery stub pointing agents to live CLI help.
 */
export function createSkillMarkdown(): string {
    const markdown = `---
name: expo-axi
description: ${JSON.stringify(SKILL_DESCRIPTION)}
user-invocable: false
author: ${SKILL_AUTHOR}
---

# expo-axi

${DESCRIPTION}

Use expo-axi whenever a task touches Expo or EAS: app config, \`expo-doctor\`, SDK dependency mismatches, prebuild, EAS builds and build failure logs, OTA updates, channels, branches, store submissions, or EAS environment variable metadata.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- \`npx -y expo-axi\` for the live Expo/EAS overview of the current project
- \`npx -y expo-axi --help\` for the command index
- \`npx -y expo-axi <command> --help\` for per-command usage

Writes preview what they would do until \`--confirm\`; read the preview before confirming.
`;
    if (markdown.length > MAX_SKILL_MARKDOWN_CHARS) {
        throw new Error(
            `generated SKILL.md is ${markdown.length} chars; keep it a stub under ${MAX_SKILL_MARKDOWN_CHARS} and defer guidance to the CLI`,
        );
    }
    return markdown;
}
