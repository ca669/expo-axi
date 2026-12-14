import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { axiError, errnoText, usageError } from "./errors.js";
import { obj, str, type Json } from "./render.js";

export interface LocalProjectInfo {
    dir: string;
    hasPackageJson: boolean;
    hasExpoDep: boolean;
    expoSdk?: string;
    reactNativeVersion?: string;
    appName?: string;
    slug?: string;
    appVersion?: string;
    easProjectId?: string;
    configFile?: string;
    hasEasJson: boolean;
    easBuildProfiles: string[];
    easSubmitProfiles: string[];
    hasIosDir: boolean;
    hasAndroidDir: boolean;
}

/** Resolve and validate `--cwd` (defaults to `process.cwd()`). */
export function resolveProjectDir(explicitCwd: string | undefined): string {
    const target = resolve(explicitCwd ?? process.cwd());
    if (!existsSync(target)) {
        throw usageError(`directory does not exist: ${target}`, [
            "Pass a valid Expo project directory with --cwd <dir>",
        ]);
    }
    try {
        if (!statSync(target).isDirectory()) {
            throw usageError(`path is not a directory: ${target}`, ["Pass a directory path to --cwd <dir>"]);
        }
    } catch (error) {
        if (error instanceof Error && error.name === "AxiError") {
            throw error;
        }
        throw axiError(`cannot access ${target}: ${errnoText(error)}`, "FS_ERROR");
    }
    return target;
}

function readJsonFile(path: string): Json | undefined {
    if (!existsSync(path)) {
        return undefined;
    }
    try {
        const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
        return obj(parsed);
    } catch {
        return undefined;
    }
}

const APP_CONFIG_FILES = ["app.config.ts", "app.config.js", "app.config.cjs", "app.config.mjs", "app.json"] as const;

/** Cheap local filesystem inspection (zero subprocesses) used by `home` and write previews. */
export function inspectLocalProject(dir: string): LocalProjectInfo {
    const pkg = readJsonFile(join(dir, "package.json"));
    const deps = obj(pkg?.["dependencies"]);
    const devDeps = obj(pkg?.["devDependencies"]);
    const expoSdk = str(deps["expo"] ?? devDeps["expo"]) || undefined;
    const reactNativeVersion = str(deps["react-native"] ?? devDeps["react-native"]) || undefined;

    const configFile = APP_CONFIG_FILES.find((file) => existsSync(join(dir, file)));
    const appJson = readJsonFile(join(dir, "app.json"));
    const expoBlock = obj(appJson?.["expo"]);
    const extraBlock = obj(expoBlock["extra"]);
    const easExtra = obj(extraBlock["eas"]);

    const appName = str(expoBlock["name"] ?? pkg?.["name"]) || undefined;
    const slug = str(expoBlock["slug"]) || undefined;
    const appVersion = str(expoBlock["version"] ?? pkg?.["version"]) || undefined;
    const easProjectId = str(easExtra["projectId"]) || undefined;

    const easJson = readJsonFile(join(dir, "eas.json"));
    const easBuildProfiles = Object.keys(obj(easJson?.["build"]));
    const easSubmitProfiles = Object.keys(obj(easJson?.["submit"]));

    return {
        dir,
        hasPackageJson: pkg !== undefined,
        hasExpoDep: expoSdk !== undefined,
        ...(expoSdk !== undefined ? { expoSdk } : {}),
        ...(reactNativeVersion !== undefined ? { reactNativeVersion } : {}),
        ...(appName !== undefined ? { appName } : {}),
        ...(slug !== undefined ? { slug } : {}),
        ...(appVersion !== undefined ? { appVersion } : {}),
        ...(easProjectId !== undefined ? { easProjectId } : {}),
        ...(configFile !== undefined ? { configFile } : {}),
        hasEasJson: easJson !== undefined,
        easBuildProfiles,
        easSubmitProfiles,
        hasIosDir: existsSync(join(dir, "ios")),
        hasAndroidDir: existsSync(join(dir, "android")),
    };
}

/** Read a single build profile object from `eas.json` when available (used in build previews). */
export function readEasBuildProfile(dir: string, profile: string): Json | undefined {
    const easJson = readJsonFile(join(dir, "eas.json"));
    if (easJson === undefined) {
        return undefined;
    }
    const build = obj(easJson["build"]);
    const entry = build[profile];
    if (entry === undefined || entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        return undefined;
    }
    return obj(entry);
}
