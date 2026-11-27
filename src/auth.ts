import fs from "node:fs";
import { JWT } from "google-auth-library";
import { CLI_PATH, KEY_FILE, SCOPES } from "./config.js";

export class CredentialsMissingError extends Error {
  constructor() {
    super(
      `No Play Console service-account key found. Ask the user for the path to their downloaded ` +
        `JSON key and run: "${CLI_PATH}" import-key "<path-to-key.json>" --move  ` +
        `(never read or print the key file yourself).`,
    );
    this.name = "CredentialsMissingError";
  }
}

/** The key exists but this process may not read it: Claude's shell commands run inside the Claude Code sandbox. */
export class CredentialsUnreadableError extends Error {
  constructor() {
    super(
      `The key file exists but this process is not allowed to read it (${KEY_FILE}). That is the Claude Code sandbox doing its job: ` +
        `only the play-console MCP server that Claude Code starts may read the key. Use the mcp__play-console__* tools for anything that needs Google.`,
    );
    this.name = "CredentialsUnreadableError";
  }
}

export interface KeyIdentity {
  clientEmail: string;
  projectId: string | null;
}

let cached: { mtimeMs: number; auth: JWT; identity: KeyIdentity } | null = null;

const isPermissionError = (e: unknown) => (e as NodeJS.ErrnoException)?.code === "EACCES" || (e as NodeJS.ErrnoException)?.code === "EPERM";

function load() {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(KEY_FILE);
  } catch (e) {
    cached = null;
    if (isPermissionError(e)) throw new CredentialsUnreadableError();
    throw new CredentialsMissingError();
  }
  // Re-read when the key is replaced, so an import takes effect without restarting the server.
  if (cached && cached.mtimeMs === stat.mtimeMs) return cached;

  const invalid = new Error(`The installed key is not a valid service-account JSON. Re-import it with "${CLI_PATH}" import-key.`);
  let raw: any;
  try {
    raw = JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
  } catch (e) {
    if (isPermissionError(e)) throw new CredentialsUnreadableError();
    // JSON.parse messages quote the input, which would leak key material into tool output.
    throw invalid;
  }
  if (raw?.type !== "service_account" || typeof raw.client_email !== "string" || typeof raw.private_key !== "string") throw invalid;
  const auth = new JWT({ email: raw.client_email, key: raw.private_key, scopes: SCOPES });
  cached = {
    mtimeMs: stat.mtimeMs,
    auth,
    identity: { clientEmail: raw.client_email, projectId: raw.project_id ?? null },
  };
  return cached;
}

export function getAuth(): JWT {
  return load().auth;
}

/** Non-secret identity only. The private key never leaves this module. */
export function keyIdentity(): KeyIdentity | null {
  try {
    return load().identity;
  } catch (e) {
    if (e instanceof CredentialsMissingError) return null;
    throw e;
  }
}
