import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CredentialsMissingError, CredentialsUnreadableError, keyIdentity } from "./auth.js";
import { CONFIG_DIR, CREDS_DIR, KEY_FILENAME } from "./config.js";
import { currentRules, type Rules } from "./rules.js";

const MAX_OUTPUT_CHARS = 80_000;

export function ok(value: unknown): CallToolResult {
  let text = typeof value === "string" ? value : JSON.stringify(value ?? { ok: true }, null, 2);
  if (text.length > MAX_OUTPUT_CHARS) {
    text = text.slice(0, MAX_OUTPUT_CHARS) + `\n... [truncated ${text.length - MAX_OUTPUT_CHARS} chars; narrow the request]`;
  }
  return { content: [{ type: "text", text }] };
}

/**
 * Builds an error result from only the API's error payload. The gaxios request config
 * (which carries the bearer token) is never serialized.
 */
export function toolError(e: unknown): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(describeError(e), null, 2) }] };
}

export function describeError(e: unknown): Record<string, unknown> {
  if (e instanceof CredentialsMissingError) return { configured: false, error: e.message };
  if (e instanceof CredentialsUnreadableError) return { configured: false, sandboxed: true, error: e.message };
  const err = e as any;
  const status: number | undefined = err?.response?.status ?? (typeof err?.status === "number" ? err.status : undefined);
  const data = err?.response?.data;
  const apiError = typeof data?.error === "object" ? data.error : undefined;
  const message: string =
    apiError?.message ??
    (typeof data?.error === "string" ? `${data.error}${data.error_description ? `: ${data.error_description}` : ""}` : undefined) ??
    (err instanceof Error ? err.message : String(err));

  const out: Record<string, unknown> = { error: message };
  if (status) out.status = status;
  if (apiError?.status) out.reason = apiError.status;
  if (apiError?.details) out.details = apiError.details;
  const hint = hintFor(status, message);
  if (hint) out.hint = hint;
  return out;
}

// Play's most common rejection messages, mapped to the fix. Checked before the generic status hints.
// Numbers and dates come from the current (live-verified) rules, never from this file.
const PLAY_ERROR_HINTS: [RegExp, () => string][] = [
  [/only releases with status draft may be created on draft app/i, () => 'This app has never been published, so only draft releases are allowed. Retry with status: "draft", then roll out the first release from Play Console.'],
  [/changesNotSentForReview|cannot be sent for review automatically/i, () => "Retry with changesNotSentForReview: true, then press 'Send for review' in Play Console > Publishing overview."],
  [/version code .*(already been used|has been used)|versionCode .*already/i, () => "Bump versionCode above highestVersionCode from play_list_tracks and rebuild."],
  [/signed in debug mode|debug certificate|debuggable/i, () => "The build is debug-signed or debuggable. Build the release variant and sign it with your upload key."],
  [
    /wrong key|signed with a different|upload key|certificate.*(fingerprint|does not match)/i,
    () => "The bundle is signed with a different key than Play expects. Compare its SHA-1 with Play Console > Test and release > App integrity > Upload key; request an upload key reset there if it was lost.",
  ],
  [
    /target(s|ed)? (api|sdk) level|targetSdkVersion|must target/i,
    () => {
      const r = currentRules();
      return `Raise targetSdkVersion to ${r.targetSdk.phone}+ (phone/tablet; Wear OS ${r.targetSdk.wear}, TV ${r.targetSdk.tv}), required since ${r.targetSdk.since}. ${rulesProvenance(r)}`;
    },
  ],
  [/billing library|billingclient/i, () => `Upgrade Play Billing Library to version ${currentRules().billing.minMajor}+ (RevenueCat users: upgrade to the SDK major that bundles it). ${rulesProvenance(currentRules())}`],
  [
    /16 ?kb|page size/i,
    () => `Rebuild native code 16 KB-aligned: AGP 8.5.1+, NDK r28+ (or r27 with -Wl,-z,max-page-size=16384), updated native SDKs. Updates without it are blocked from ${currentRules().pageSize.blockingFrom}. ${rulesProvenance(currentRules())}`,
  ],
  [/64-bit/i, () => "Include arm64-v8a (and x86_64 if you ship x86) native libraries."],
  [/android:exported|exported/i, () => "Set android:exported on every activity, service and receiver that has an intent-filter (including ones from libraries)."],
  [/declar|permission.*(require|not allowed)|sensitive permission/i, () => "Complete the matching declaration in Play Console > App content (or remove the permission). play_preflight_check lists which ones the build needs."],
];

function rulesProvenance(r: Rules): string {
  return r.source === "live" ? `(Verified against Google ${r.checkedAt}.)` : `(Not verified live: ${r.warnings[0] ?? "source unknown"})`;
}

function hintFor(status: number | undefined, message: string): string | undefined {
  const email = safeEmail();
  const play = PLAY_ERROR_HINTS.find(([re]) => re.test(message));
  if (play) return play[1]();
  if (/invalid_grant|invalid_client|Invalid JWT/i.test(message)) {
    return "Google rejected the service-account key (deleted/revoked key, or system clock skew). Create a new JSON key and re-import it.";
  }
  if (/has not been used in project|is disabled/i.test(message)) {
    return "Enable this API in the service account's Google Cloud project (the error message contains the link), wait a minute, and retry.";
  }
  // Google answers some missing-permission cases with 401 "insufficient permissions"; that is not a bad key.
  if (status === 403 || /does not have permission|permission denied|insufficient permissions/i.test(message)) {
    return (
      `The service account${email ? ` (${email})` : ""} lacks Play Console permission for this app/action. In Play Console > Users and permissions, ` +
      `invite it (or edit it) and grant the needed app permissions; purchases, voided purchases and refunds need "View financial data" and ` +
      `"Manage orders and subscriptions"; tester lists and internal app sharing need "Manage testing tracks and edit tester lists". ` +
      `Changes can take a few minutes to apply.`
    );
  }
  if (status === 404 && /package|application/i.test(message)) {
    return "The package is not in this developer account, or the service account has no access to it. Note: the API cannot create apps; the app (and its first AAB) must be created in the Play Console UI.";
  }
  if (status === 401) {
    return "Authentication failed. Re-import a fresh service-account key.";
  }
  return undefined;
}

function safeEmail(): string | undefined {
  try {
    return keyIdentity()?.clientEmail;
  } catch {
    return undefined;
  }
}

export function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Resolves an upload path and refuses anything inside the credentials folder. */
export function assertUploadFile(p: string): string {
  const resolved = path.resolve(expandHome(p));
  let real: string;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    throw new Error(`File not found: ${resolved}`);
  }
  if (!fs.statSync(real).isFile()) throw new Error(`Not a file: ${real}`);
  const protectedDirs = [CREDS_DIR, CONFIG_DIR].map((d) => {
    try {
      return fs.realpathSync(d);
    } catch {
      return d; // may not exist yet; compare against the configured path
    }
  });
  if (protectedDirs.some((d) => real === d || real.startsWith(d + path.sep)) || path.basename(real) === KEY_FILENAME) {
    throw new Error("Refusing to read files from the credentials folder.");
  }
  return real;
}

export interface ToolConfig<S extends z.ZodRawShape> {
  title: string;
  description: string;
  inputSchema: S;
  annotations?: ToolAnnotations;
}

/** Registers a tool whose handler returns plain data; errors become structured tool errors. */
export function defineTool<S extends z.ZodRawShape>(
  server: McpServer,
  name: string,
  config: ToolConfig<S>,
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
): void {
  const cb = async (args: z.infer<z.ZodObject<S>>) => {
    try {
      return ok(await handler(args));
    } catch (e) {
      return toolError(e);
    }
  };
  server.registerTool(name, config, cb as any);
}

// Shared schema pieces.
export const packageName = z
  .string()
  .regex(/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/, "Must be an Android application ID like com.example.app")
  .describe("Android application ID (applicationId), e.g. com.example.app");

export const writeOptions = {
  validateOnly: z
    .boolean()
    .optional()
    .describe("Dry run: validate the edit with Google and discard it instead of committing. Default false."),
  changesNotSentForReview: z
    .boolean()
    .optional()
    .describe(
      "Commit without sending changes for review (needed when Google asks for it, e.g. after a rejection). You then send for review from Play Console.",
    ),
};

export const trackName = z
  .string()
  .describe("Track: internal, alpha (closed testing), beta (open testing), production, or a custom closed-testing track name");

export const releaseNotes = z
  .array(z.object({ language: z.string().describe("BCP-47, e.g. en-US"), text: z.string().max(500) }))
  .optional()
  .describe("What's new text per language (max 500 chars each)");
