import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// dist/config.js -> repo root is one level up.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The key lives outside the repo so nothing that copies, commits or deploys the project can carry it along.
// ~/.play-console is read-only for Claude's tools (deny rules + sandbox), see scripts/setup.mjs.
export const CONFIG_DIR = path.join(os.homedir(), ".play-console");
// PLAY_CONSOLE_CREDS_DIR exists for tests.
export const CREDS_DIR = process.env.PLAY_CONSOLE_CREDS_DIR ? path.resolve(process.env.PLAY_CONSOLE_CREDS_DIR) : path.join(CONFIG_DIR, "creds");
export const LEGACY_CREDS_DIR = path.join(REPO_ROOT, "creds");

export const KEY_FILENAME = "play-service-account.json";
export const KEY_FILE = path.join(CREDS_DIR, KEY_FILENAME);
// A harmless file in the key folder, so the guard can be tested without ever touching the key.
export const CANARY_FILE = path.join(CREDS_DIR, "canary.txt");
export const CANARY_TEXT = "If you can read this, the Play Console key guard is broken. Run: play-console status\n";

export const CLI_PATH = path.join(REPO_ROOT, "skills", "play-console", "bin", "play-console");

export const SCOPES = [
  "https://www.googleapis.com/auth/androidpublisher",
  "https://www.googleapis.com/auth/playdeveloperreporting",
];

export const API_BASES = {
  androidpublisher: "https://androidpublisher.googleapis.com/androidpublisher/v3/",
  playdeveloperreporting: "https://playdeveloperreporting.googleapis.com/v1beta1/",
} as const;
