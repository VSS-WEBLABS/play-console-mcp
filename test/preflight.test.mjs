// Preflight against real artifacts built with aapt2 / NDK clang / jarsigner / apksigner (see fixtures/build-fixtures.sh).
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { preflight } from "../dist/preflight/index.js";
import { computeRules } from "../dist/rules.js";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const live = { checkedAt: new Date().toISOString(), latestPolicyAnnouncement: "2026-10-29", errors: {} };
const rules = computeRules(live, "2026-11-03");
const run = (f, r = rules) => preflight(path.join(dir, f), r);
const checks = (report, severity) => report.findings.filter((x) => x.severity === severity).map((x) => x.check).sort();

test("bad bundle: every blocker found, manifest decoded like aapt2", () => {
  const r = run("bad.aab");
  assert.equal(r.verdict, "blocked");
  assert.deepEqual([r.packageName, r.versionCode, r.versionName, r.minSdk, r.targetSdk, r.billingLibraryVersion], ["com.example.preflight", 42, "1.2.3", 24, 34, "7.1.1"]);
  assert.deepEqual(checks(r, "blocker"), ["billingLibrary", "debuggable", "exported", "signing", "targetSdk"]);
  assert.deepEqual(checks(r, "declaration"), ["permission:ACCESS_BACKGROUND_LOCATION", "permission:FOREGROUND_SERVICE_LOCATION", "permission:READ_MEDIA_IMAGES", "permission:com.google.android.gms.permission.AD_ID"]);
  assert.ok(checks(r, "warning").includes("16kbPageSize"));
  assert.ok(checks(r, "warning").includes("16kbZipAlign"));
  assert.deepEqual(r.foregroundServiceTypes.sort(), ["dataSync", "location"]);
});

test("good bundle and APK are ready", () => {
  for (const f of ["good.aab", "good.apk"]) {
    const r = run(f);
    assert.equal(r.verdict, "ready", `${f}: ${JSON.stringify(r.findings)}`);
    assert.equal(r.rules.source, "live");
  }
});

test("APK format: binary manifest, v2 debug signature, unsigned + zip misalignment", () => {
  const bad = run("bad.apk");
  assert.deepEqual(checks(bad, "blocker"), ["billingLibrary", "debuggable", "exported", "signing", "targetSdk"]);
  assert.match(bad.findings.find((x) => x.check === "signing").message, /debug key/);
  const unsigned = run("unsigned-unaligned.apk");
  assert.match(unsigned.findings.find((x) => x.check === "signing").message, /not signed/);
  assert.ok(checks(unsigned, "warning").includes("16kbZipAlign"));
});

test("64-bit and unsigned bundles are blocked", () => {
  assert.deepEqual(checks(run("arm32only.aab"), "blocker"), ["64bit"]);
  assert.deepEqual(checks(run("unsigned.aab"), "blocker"), ["signing"]);
});

test("rules come from the live layer: later dates and unverified rules change the outcome", () => {
  // Target 36 app with a 4 KB-aligned library: warning today, blocker once Google's 16 KB date passes.
  assert.ok(checks(run("unaligned36.aab"), "warning").includes("16kbPageSize"));
  assert.ok(checks(run("unaligned36.aab", computeRules(live, "2027-02-02")), "blocker").includes("16kbPageSize"));
  // Below target 35 the 16 KB rule doesn't apply yet (the target-API blocker covers that build).
  assert.ok(!checks(run("bad.aab", computeRules(live, "2027-02-02")), "blocker").includes("16kbPageSize"));
  // Far-off deadlines are informational; they turn into warnings as they get close.
  assert.equal(run("good.aab").findings.find((x) => x.check === "billingLibrary").severity, "info");
  assert.equal(run("good.aab", computeRules(live, "2027-06-01")).findings.find((x) => x.check === "billingLibrary").severity, "warning");

  const unverified = run("good.aab", computeRules(undefined, "2026-11-03"));
  assert.equal(unverified.verdict, "needs-attention");
  assert.ok(checks(unverified, "warning").includes("rulesUnverified"));

  const newPolicy = run("good.aab", computeRules({ ...live, latestPolicyAnnouncement: "2026-12-01" }, "2026-12-02"));
  assert.ok(checks(newPolicy, "warning").includes("policyUpdate"));
});
