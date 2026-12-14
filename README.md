# expo-axi

An [AXI](https://axi.md/) CLI for **Expo** and **EAS Cloud**, built for AI agents: compact project config summaries, `expo-doctor` and SDK dependency checks, EAS builds with automatic log error extraction, OTA updates, channels, branches, store submissions, and metadata-only EAS environment variables — with `--confirm` previews on every write.

Outputs token-efficient [TOON](https://toonformat.dev/) on stdout (`--json` accepted anywhere). Errors are structured (`error:` / `code:` / `help[]`) on stdout with deterministic exit codes (`0` success/no-op, `1` error, `2` usage error).

## Requirements

- Node.js >= 20
- For local Expo commands: `expo` (project-local `node_modules/.bin/expo` or on `PATH`; override with `EXPO_AXI_EXPO_BIN`) and optionally `expo-doctor` (`EXPO_AXI_DOCTOR_BIN`)
- For EAS Cloud commands: `eas-cli` on `PATH` or in `node_modules/.bin/eas` (`npm install -g eas-cli`, or override with `EXPO_AXI_EAS_BIN`), authenticated via `expo-axi auth login` or `EXPO_TOKEN`

## Install

```sh
npm install -g expo-axi
expo-axi     # live overview of the current Expo/EAS project
```

From source:

```sh
git clone https://github.com/ca669/expo-axi.git && cd expo-axi
npm install
npm link
```

## Agent Integration

Option 1 — **SessionStart hook** (recommended; gives agents live project context at session start):

```sh
cd <your-expo-repo>
expo-axi setup hooks           # preview
expo-axi setup hooks --confirm # install for Claude Code, Codex and OpenCode
```

Option 2 — **Installable Agent Skill** (zero per-session token cost, loads on demand):

```sh
npx skills add ca669/expo-axi --skill expo-axi
```

## Commands

| Command                                                                                                                            | What it does                                                                                       | `--confirm`            |
| ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------- |
| `expo-axi [--cwd <dir>]`                                                                                                           | Live overview: local Expo project, SDK, `eas.json` profiles, EAS auth, recent builds, and channels | no                     |
| `config [--type public\|prebuild\|introspect] [--full]`                                                                            | Compact summary of resolved Expo config with secret redaction                                      | no                     |
| `doctor [--full]`                                                                                                                  | Non-interactive `expo-doctor` summary; expands only failing checks by default                      | no                     |
| `deps check` / `deps fix`                                                                                                          | Check or fix SDK package version mismatches (`fix` is idempotent)                                  | `fix`: yes             |
| `prebuild [--platform ios\|android\|all] [--clean] [--no-install]`                                                                 | Generate or clean native `ios/` and `android/` directories                                         | yes                    |
| `build list` / `build show <id>`                                                                                                   | List recent EAS builds (status counts, `--fields`, `--limit`) or show build details                | no                     |
| `build logs <id> [--phase <name>] [--tail <1-500>] [--full]`                                                                       | Download EAS build logs and extract the failing phase and error highlights                         | no                     |
| `build create --platform … [--profile …] [--message …] [--auto-submit] [--no-wait]`                                                | Queue a billed EAS Cloud build                                                                     | yes                    |
| `build cancel <id>`                                                                                                                | Cancel an active EAS build (idempotent no-op if already finished/errored/canceled)                 | yes                    |
| `update list` / `update show <group-id>`                                                                                           | List or inspect EAS OTA update groups                                                              | no                     |
| `update publish --branch <name> --message <text> [--platform …]`                                                                   | Publish a live OTA update; preview lists channels pointing to the branch                           | yes                    |
| `channel list` / `channel show <name>` / `channel point <ch> --branch <br>`                                                        | Inspect channels or repoint a channel to a branch (idempotent)                                     | `point`: yes           |
| `branch list` / `branch show <name>` / `branch create <name>` / `branch delete <name>`                                             | Inspect, create, or delete EAS update branches (idempotent)                                        | `create`/`delete`: yes |
| `submit create --platform ios\|android (--id <id> \| --latest) [--profile …]`                                                      | Submit a finished build to App Store Connect or Google Play                                        | yes                    |
| `env list` / `env set <NAME> --environment <env> (--value-stdin \| --value-file <path>)` / `env delete <NAME> --environment <env>` | Metadata-only EAS env listing (values never printed) and safe secret writes                        | `set`/`delete`: yes    |
| `auth status` / `auth login` / `auth logout`                                                                                       | Check EAS auth status or run human login/logout                                                    | no                     |
| `setup hooks [--remove]`                                                                                                           | Install or remove project-scoped SessionStart hooks                                                | yes                    |
| `self-update [--check]`                                                                                                            | Report installed vs. latest npm version of `expo-axi` (never installs)                             | no                     |

## Safety Guardrails

- **Always non-interactive:** sets `CI=1`, `EXPO_NO_TELEMETRY=1`, `NO_COLOR=1`, and passes `--non-interactive` to every EAS command so agents never hang on prompts.
- **Preview before write:** every mutating command previews what will change and exits `0` until `--confirm` is passed.
- **Secret protection:** `env list` prints whitelisted metadata only (never values); `env set` refuses `--value` on the command line; `config` redacts secret-looking keys even with `--full`.
- **Read-only mode:** set `EXPO_AXI_READ_ONLY=1` to refuse every mutating command and `auth login`/`logout`.

## Development

```sh
npm install
npm run build:skill
npm run check
```

MIT licensed. Copyright (c) 2026 Pascal Misler.

## Other AXI tools

- [`stackit-axi`](https://github.com/ca669/stackit-axi): StackIT Cloud CLI for agents (projects, servers, volumes, networks, public IPs, security groups, SKE, PostgreSQL Flex, DNS, Object Storage, and Secrets Manager metadata, with `--confirm` write previews)
- [`mariadb-axi`](https://github.com/ca669/mariadb-axi): Read-only MariaDB CLI for agents, plus `mariadb-rw-axi` (write-capable MariaDB CLI for agents, loopback hosts only)
