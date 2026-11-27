import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CredentialsUnreadableError, getAuth, keyIdentity, type KeyIdentity } from "../auth.js";
import { reporting } from "../clients.js";
import { CLI_PATH, CREDS_DIR, REPO_ROOT } from "../config.js";
import { readEdit } from "../edits.js";
import { guardStatus } from "../guard-status.js";
import { getRules } from "../rules.js";
import { defineTool, describeError, packageName } from "../util.js";

/** Runtime health, the key guard's layers, and how trustworthy the Play rules are right now; surfaced so the skill can react. */
export async function environmentInfo() {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const rules = await getRules();
  const guard = guardStatus();
  return {
    node: { version: process.versions.node, ok: nodeMajor >= 22, ...(nodeMajor < 22 ? { fix: "Google's client libraries need Node 22+. Re-run: play-console setup" } : {}) },
    guard: { ok: guard.ok, problems: guard.problems, ...(guard.fix ? { fix: guard.fix } : {}) },
    rules: {
      source: rules.source,
      checkedAt: rules.checkedAt,
      warnings: rules.warnings,
      drift: rules.drift,
      ...(rules.outdatedDependencies.length ? { outdatedDependencies: rules.outdatedDependencies, update: "play-console update" } : {}),
    },
  };
}

/** Every app the service account can see in Play Console, so the user never has to type a package name. */
async function listAccessibleApps() {
  const apps: { packageName: string; displayName: string | null }[] = [];
  let pageToken: string | undefined;
  do {
    const { data } = await reporting().apps.search({ pageSize: 1000, pageToken });
    for (const app of data.apps ?? []) {
      if (app.packageName) apps.push({ packageName: app.packageName, displayName: app.displayName ?? null });
    }
    pageToken = data.nextPageToken ?? undefined;
  } while (pageToken);
  return apps;
}

export function registerStatusTools(server: McpServer) {
  defineTool(
    server,
    "play_auth_status",
    {
      title: "Check Play Console connection",
      description:
        "Call this first in any Play Console task. Reports whether a service-account key is installed (never returns key contents), " +
        "which service account is used, whether Google accepts it, every app it can access (apps: packageName + displayName; use these " +
        "instead of asking the user for a package name), and, when packageName is given, whether it can access that app. " +
        "If not configured, returns the import command for the user to run. Also reports runtime health, the key guard's layers " +
        "(environment.guard; relay its problems) and whether the Play rules were verified against Google just now (environment.rules; relay warnings).",
      inputSchema: { packageName: packageName.optional() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName }) => {
      const environment = await environmentInfo();
      let identity: KeyIdentity | null;
      try {
        identity = keyIdentity();
      } catch (e) {
        if (e instanceof CredentialsUnreadableError) return { ...describeError(e), environment };
        throw e;
      }
      if (!identity) {
        return {
          configured: false,
          credsDir: CREDS_DIR,
          importCommand: `! "${CLI_PATH}" import-key "<path-to-downloaded-key.json>" --move`,
          setupGuide: path.join(REPO_ROOT, "skills", "play-console", "reference", "setup-guide.md"),
          rule: "Never read, print, or copy the key file. Ask the user for its path and have them run importCommand themselves (Claude's shell may not write the key folder).",
          environment,
        };
      }

      const out: Record<string, unknown> = {
        configured: true,
        serviceAccount: identity.clientEmail,
        projectId: identity.projectId,
      };
      try {
        await getAuth().getAccessToken(); // token itself is discarded
        out.keyAccepted = true;
      } catch (e) {
        out.keyAccepted = false;
        out.keyError = describeError(e);
        return { ...out, environment };
      }
      try {
        out.apps = await listAccessibleApps();
        if (!(out.apps as unknown[]).length) {
          out.appsHint = "No apps visible yet. Invite serviceAccount in Play Console > Users and permissions; access can take a few minutes, occasionally up to a day.";
        }
      } catch (e) {
        out.appsError = describeError(e);
      }
      if (packageName) {
        try {
          await readEdit(packageName, async () => undefined);
          out.appAccess = { packageName, ok: true };
        } catch (e) {
          out.appAccess = { packageName, ok: false, ...describeError(e) };
        }
      }
      return { ...out, environment };
    },
  );
}
