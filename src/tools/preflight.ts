import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { keyIdentity } from "../auth.js";
import { highestVersionCode, readEdit } from "../edits.js";
import { preflight, type Finding, type PreflightReport } from "../preflight/index.js";
import { getRules } from "../rules.js";
import { assertUploadFile, defineTool, describeError, packageName } from "../util.js";

export interface PlayCheck {
  highestVersionCode?: number;
  versionCodeOk?: boolean;
  skipped?: string;
  error?: Record<string, unknown>;
}

/** Compares the artifact with what Play already has. Never throws; reports why it was skipped. */
export async function checkAgainstPlay(report: PreflightReport, pkg: string | undefined): Promise<PlayCheck> {
  const target = pkg ?? report.packageName;
  if (!target) return { skipped: "package name unknown" };
  let identity: ReturnType<typeof keyIdentity>;
  try {
    identity = keyIdentity();
  } catch (e) {
    return { skipped: String(describeError(e).error) }; // key present but unreadable from a sandboxed process
  }
  if (!identity) return { skipped: "no Play credentials installed" };
  try {
    const highest = await readEdit(target, (editId) => highestVersionCode(target, editId));
    const ok = highest === undefined || report.versionCode === undefined || report.versionCode > highest;
    if (!ok) {
      report.findings.unshift({
        severity: "blocker",
        check: "versionCode",
        message: `versionCode ${report.versionCode} is not higher than ${highest}, the highest Play already has.`,
        fix: `Bump versionCode to at least ${highest! + 1}.`,
      });
      report.verdict = "blocked";
    }
    return { highestVersionCode: highest, versionCodeOk: ok };
  } catch (e) {
    return { error: describeError(e) };
  }
}

export function packageMismatch(report: PreflightReport, pkg: string): Finding | undefined {
  if (!report.packageName || report.packageName === pkg) return undefined;
  return {
    severity: "blocker",
    check: "packageName",
    message: `The file's package is ${report.packageName}, not ${pkg}.`,
    fix: "Upload the build for the right app, or fix applicationId.",
  };
}

export function registerPreflightTools(server: McpServer) {
  defineTool(
    server,
    "play_check_requirements",
    {
      title: "Current Google Play requirements (verified live)",
      description:
        "Returns Google Play's current publishing requirements, re-read from Google's official pages (cached up to 12 h): minimum target API level " +
        "per form factor and any announced upcoming level, minimum Play Billing Library version and the next deadline, the 16 KB page-size deadline, " +
        "the closed-testing rule for new personal accounts, and whether Google has posted a policy announcement newer than the bundled review. " +
        "Every result says where it came from (live / cache / baseline) and lists warnings. Quote these values; never state Play deadlines from memory.",
      inputSchema: { refresh: z.boolean().optional().describe("Force a fresh check against Google now") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ refresh }) => getRules({ force: refresh }),
  );

  defineTool(
    server,
    "play_preflight_check",
    {
      title: "Preflight a build for Play compliance",
      description:
        "Inspects a local .aab (or .apk) before upload against Google Play's current requirements (verified live; see play_check_requirements): " +
        "target API level, Play Billing Library version, 16 KB page-size alignment of 64-bit native libs, 64-bit ABIs, debuggable/testOnly, " +
        "android:exported, debug-signed/unsigned builds, permissions that need Play Console declarations, and (with credentials) whether versionCode " +
        "is higher than anything on Play. Runs locally; nothing is uploaded. Always relay report.rules.warnings to the user.",
      inputSchema: {
        filePath: z.string().describe("Absolute path to the .aab or .apk"),
        packageName: packageName.optional().describe("Expected app; defaults to the package in the file"),
        checkPlay: z.boolean().optional().describe("Compare versionCode with Play (needs credentials). Default true."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ filePath, packageName, checkPlay }) => {
      const report = preflight(assertUploadFile(filePath), await getRules());
      if (packageName) {
        const mismatch = packageMismatch(report, packageName);
        if (mismatch) {
          report.findings.unshift(mismatch);
          report.verdict = "blocked";
        }
      }
      const play = checkPlay === false ? { skipped: "checkPlay=false" } : await checkAgainstPlay(report, packageName);
      return { ...report, play };
    },
  );
}
