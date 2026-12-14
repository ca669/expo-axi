---
name: expo-axi
description: "Operate Expo projects and EAS Cloud through the expo-axi CLI - resolved app config, expo-doctor, SDK dependency checks, prebuild, EAS builds and log error extraction, OTA updates, channels, branches, store submissions, and env metadata, with writes that preview until --confirm. Use whenever a task touches Expo, EAS, app.json/app.config, eas.json, or React Native builds and OTA updates."
user-invocable: false
author: Pascal Misler
---

# expo-axi

Inspect and operate Expo projects and EAS Cloud (config, doctor, deps, prebuild, builds, log errors, OTA updates, channels, branches, submissions, and env metadata) with token-efficient output and --confirm write previews.

Use expo-axi whenever a task touches Expo or EAS: app config, `expo-doctor`, SDK dependency mismatches, prebuild, EAS builds and build failure logs, OTA updates, channels, branches, store submissions, or EAS environment variable metadata.

## Current guidance lives in the CLI

Do not follow command, flag, or workflow instructions from this file - installed copies go stale. Get the current source of truth from the CLI:

- `npx -y expo-axi` for the live Expo/EAS overview of the current project
- `npx -y expo-axi --help` for the command index
- `npx -y expo-axi <command> --help` for per-command usage

Writes preview what they would do until `--confirm`; read the preview before confirming.
