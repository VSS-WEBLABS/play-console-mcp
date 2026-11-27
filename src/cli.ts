#!/usr/bin/env node
// play-console CLI: manages the service-account key without ever printing it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CredentialsUnreadableError, getAuth, keyIdentity } from "./auth.js";
import { CANARY_FILE, CANARY_TEXT, CLI_PATH, CONFIG_DIR, CREDS_DIR, KEY_FILE } from "./config.js";
import { readEdit } from "./edits.js";
import { guardStatus } from "./guard-status.js";
import { preflight } from "./preflight/index.js";
import { getRules, type Rules } from "./rules.js";
import { checkAgainstPlay } from "./tools/preflight.js";
import { assertUploadFile, describeError, expandHome } from "./util.js";

const USAGE = `Usage: play-console <command>

  status [--package <applicationId>]   Show key / MCP / skill / guard state (and live-check an app)
  requirements [--refresh]             Current Google Play requirements, verified against Google's pages
  preflight <file.aab|apk> [--package <applicationId>]
                                       Check a build against those requirements before uploading
  import-key <path.json> [--move]      Validate and install a service-account JSON key (--move deletes the original)
  remove-key                           Delete the installed key
  setup | update | uninstall           Install, upgrade (with rollback) or remove the Claude Code integration
`;

function printRulesHeader(r: Rules) {
  const where =
    r.source === "live" ? `verified against Google at ${r.checkedAt}` : r.source === "cache" ? `cached from ${r.checkedAt} (refresh failed)` : `built-in baseline from ${r.baselineVerifiedOn} (NOT verified)`;
  console.log(`rules: ${where}`);
  for (const w of r.warnings) console.log(`  ! ${w}`);
  for (const d of r.drift) console.log(`  ~ ${d}`);
}

async function requirements(args: string[]) {
  const r = await getRules({ force: args.includes("--refresh") });
  printRulesHeader(r);
  const t = r.targetSdk;
  console.log(`
target API     : ${t.phone}+ for phones/tablets (Wear OS ${t.wear}, Automotive ${t.automotive}, TV ${t.tv}, XR ${t.xr}) since ${t.since}${t.extensionUntil ? `; extensions until ${t.extensionUntil}` : ""}
                 existing apps below ${t.existingApps} are hidden from new users on newer Android${t.upcoming.map((u) => `\n                 upcoming: ${u.phone}+ from ${u.since}`).join("")}
billing library: ${r.billing.minMajor}+${r.billing.extensionOnly ? ` (${r.billing.extensionOnly.version} only with an extension, until ${r.billing.extensionOnly.until})` : ""}${r.billing.next ? `; ${r.billing.next.version}+ from ${r.billing.next.requiredFrom}` : ""}
16 KB pages    : apps targeting ${r.pageSize.appliesFromTargetSdk}+; updates blocked without it from ${r.pageSize.blockingFrom}
closed testing : ${r.closedTesting.testers} testers for ${r.closedTesting.days} days (personal accounts created after ${r.closedTesting.accountsCreatedAfter})
policy         : announcements reviewed through ${r.policy.reviewedThrough}; latest on Google: ${r.policy.latestAnnouncement ?? "unknown"}${r.policy.unreviewed ? "  <-- NEW, review it" : ""}`);
  if (r.outdatedDependencies.length) {
    console.log(`libraries      : updates available (${r.outdatedDependencies.map((d) => `${d.name} ${d.installed} -> ${d.latest}`).join(", ")}); run: play-console update`);
  }
}

async function preflightCmd(args: string[]) {
  const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--package");
  if (!file) fail("preflight needs the path to a .aab or .apk");
  const pkgIdx = args.indexOf("--package");
  const report = preflight(assertUploadFile(file), await getRules());
  printRulesHeader(await getRules());
  const play = await checkAgainstPlay(report, pkgIdx >= 0 ? args[pkgIdx + 1] : undefined);
  console.log(`\n${report.format.toUpperCase()} ${report.packageName ?? "?"} versionCode ${report.versionCode ?? "?"} targetSdk ${report.targetSdk ?? "?"}: ${report.verdict.toUpperCase()}`);
  if (play.highestVersionCode !== undefined) console.log(`Play's highest versionCode: ${play.highestVersionCode}`);
  else if (play.skipped) console.log(`Play comparison skipped: ${play.skipped}`);
  for (const f of report.findings) {
    if (f.severity === "info") continue;
    console.log(`  [${f.severity}] ${f.check}: ${f.message}${f.fix ? `\n      fix: ${f.fix}` : ""}`);
  }
  if (report.verdict === "blocked") process.exitCode = 2;
}

function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

function importKey(args: string[]) {
  const src = args.find((a) => !a.startsWith("--"));
  if (!src) fail("import-key needs the path to the downloaded JSON key.");
  const source = path.resolve(expandHome(src));
  if (!fs.existsSync(source)) fail(`File not found: ${source}`);
  if (fs.existsSync(KEY_FILE) && fs.realpathSync(source) === fs.realpathSync(KEY_FILE)) fail("That file is already the installed key.");

  let parsed: any;
  try {
    parsed = JSON.parse(fs.readFileSync(source, "utf8"));
  } catch {
    fail("File is not valid JSON. Download the key again from Google Cloud > Service accounts > Keys > Add key > JSON.");
  }
  if (parsed?.type !== "service_account") fail('Not a service-account key (expected "type": "service_account"). OAuth client JSON files do not work.');
  if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string" || !parsed.private_key.includes("PRIVATE KEY")) {
    fail("Key file is missing client_email or private_key.");
  }

  try {
    fs.mkdirSync(CREDS_DIR, { recursive: true, mode: 0o700 });
    fs.chmodSync(CREDS_DIR, 0o700);
    if (path.dirname(CREDS_DIR) === CONFIG_DIR) fs.chmodSync(CONFIG_DIR, 0o700);
    // Spotlight must not index the folder; the canary lets the guard be tested without touching the key.
    fs.writeFileSync(path.join(CREDS_DIR, ".metadata_never_index"), "");
    if (!fs.existsSync(CANARY_FILE)) fs.writeFileSync(CANARY_FILE, CANARY_TEXT, { mode: 0o600 });
    const tmp = path.join(CREDS_DIR, `.import-${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(parsed, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, KEY_FILE);
    fs.chmodSync(KEY_FILE, 0o600);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      fail(
        `writing to ${CREDS_DIR} was blocked. If Claude ran this, that is the Claude Code sandbox working as designed: the key folder is off limits ` +
          `to Claude's shell. Run the import yourself, in the Claude Code prompt as\n  ! "${CLI_PATH}" import-key "${src}" --move\nor in a terminal.`,
      );
    }
    throw e;
  }

  const moved = args.includes("--move");
  if (moved) fs.unlinkSync(source);

  console.log(`Imported service-account key.
  service account : ${parsed.client_email}
  project         : ${parsed.project_id ?? "(unknown)"}
  stored at       : ${KEY_FILE} (0600, outside the repo)
  original        : ${moved ? "deleted" : `${source} (delete it once you're done: rm "${source}")`}

Next: in Play Console > Users and permissions > Invite new users, add
  ${parsed.client_email}
and grant it access to your app(s). The MCP server picks up the key immediately; no restart needed.`);
}

function removeKey() {
  if (!fs.existsSync(KEY_FILE)) {
    console.log("No key installed.");
    return;
  }
  fs.unlinkSync(KEY_FILE);
  console.log(`Removed ${KEY_FILE}. Also delete the key in Google Cloud (IAM > Service accounts > Keys) if it is no longer needed.`);
}

async function status(args: string[]) {
  const pkgIdx = args.indexOf("--package");
  const pkg = pkgIdx >= 0 ? args[pkgIdx + 1] : undefined;
  const lines: string[] = [];
  let identity: ReturnType<typeof keyIdentity> = null;
  let unreadable = false;
  try {
    identity = keyIdentity();
  } catch (e) {
    if (!(e instanceof CredentialsUnreadableError)) throw e;
    unreadable = true;
  }
  if (identity) {
    const mode = (fs.statSync(KEY_FILE).mode & 0o777).toString(8);
    lines.push(`key            : installed (${identity.clientEmail}, project ${identity.projectId ?? "?"}, mode ${mode}) at ${KEY_FILE}`);
  } else if (unreadable) {
    lines.push(`key            : present, but not readable from this process (Claude Code sandbox, as designed; the MCP server reads it)`);
  } else {
    lines.push(`key            : NOT installed -> run yourself: ! "${CLI_PATH}" import-key <path.json> --move`);
  }

  const mcp = spawnSync("claude", ["mcp", "get", "play-console"], { encoding: "utf8", timeout: 20_000 });
  lines.push(`mcp server     : ${mcp.status === 0 ? "registered (play-console)" : "not registered -> play-console setup"}`);

  const link = path.join(os.homedir(), ".claude", "skills", "play-console");
  let skill = "not linked -> play-console setup";
  try {
    skill = `linked -> ${fs.realpathSync(link)}`;
  } catch {}
  lines.push(`skill          : ${skill}`);

  const g = guardStatus();
  const sandbox = !g.sandbox.enabled ? "OFF" : `on${g.sandbox.strict ? ", strict" : ", NOT strict"}${g.sandbox.denyRead && g.sandbox.denyWrite ? "" : ", key folder NOT denied"}`;
  lines.push(
    `key guard      : ${g.ok ? "complete" : "INCOMPLETE"} (hook: ${g.hook}${g.hookCurrent === false ? ", outdated copy" : ""}; deny rules: ${g.denyRules ? "yes" : "no"}; ` +
      `sandbox: ${sandbox}; managed lock: ${g.managed ? "yes" : "no, optional"})`,
  );
  for (const p of g.problems) lines.push(`                 ! ${p}`);
  if (g.fix) lines.push(`                 fix: ${g.fix}`);
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  lines.push(`node           : ${process.versions.node}${nodeMajor < 22 ? "  <-- Google's libraries need 22+; run: play-console setup" : ""}`);
  console.log(lines.join("\n"));
  printRulesHeader(await getRules());

  if (identity) {
    try {
      await getAuth().getAccessToken();
      console.log("google auth    : key accepted");
    } catch (e) {
      console.log(`google auth    : FAILED ${JSON.stringify(describeError(e))}`);
      return;
    }
    if (pkg) {
      try {
        await readEdit(pkg, async () => undefined);
        console.log(`app access     : ok (${pkg})`);
      } catch (e) {
        console.log(`app access     : FAILED for ${pkg} ${JSON.stringify(describeError(e))}`);
      }
    }
  }
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case "import-key":
    importKey(rest);
    break;
  case "remove-key":
    removeKey();
    break;
  case "status":
    await status(rest);
    break;
  case "requirements":
    await requirements(rest);
    break;
  case "preflight":
    await preflightCmd(rest);
    break;
  case undefined:
  case "help":
  case "--help":
  case "-h":
    console.log(USAGE);
    break;
  default:
    fail(`unknown command "${cmd}"\n\n${USAGE}`);
}
