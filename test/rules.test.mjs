// Live-rules parsing and merging. Text snippets are copied from Google's pages (Nov 2026).
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeRules,
  parseBillingTable,
  parseClosedTesting,
  parseLatestAnnouncement,
  parsePageSize,
  parseTargetSdk,
  toIsoDate,
} from "../dist/rules.js";

const TARGET_2026 =
  "Starting August 31 2026: New apps and app updates must target Android 16 (API level 36) or higher to be submitted to Google Play; " +
  "except for Wear OS and Android Automotive OS apps, which must target Android 15 (API level 35) or higher, and Android TV and Android XR apps, " +
  "which must target Android 14 (API level 34) or higher. Existing apps must target Android 15 (API level 35) or higher to remain available to new users " +
  "on devices running Android OS higher than your app's target API level. If you need more time to update your app, you'll be able to request an extension to November 1, 2026.";
const BILLING = "| Version | New app and update deadline | Extension deadline | 5 August 31, 2024 November 1, 2024 6 August 31, 2025 November 1, 2025 7 August 31, 2026 November 1, 2026 8 August 31, 2027 November 1, 2027 9 August 31, 2028 November 1, 2028";
const PAGES = "all apps targeting Android 15 (API level 35) and higher must support 16 KB memory page sizes on 64-bit devices on Google Play. Starting February 1, 2027, if your app updates don't support 16 KB memory page sizes, you won't be able to release these updates.";
const TESTERS = "Developers with personal accounts created after November 13, 2023, must run a closed test for their app with a minimum of 12 testers who have been opted in continuously for at least 14 days";

const facts = (over = {}) => ({
  checkedAt: new Date().toISOString(),
  targetSdk: parseTargetSdk(TARGET_2026),
  billing: parseBillingTable(BILLING),
  pageSize: parsePageSize(PAGES),
  closedTesting: parseClosedTesting(TESTERS),
  latestPolicyAnnouncement: "2026-10-29",
  dependencies: [],
  errors: {},
  ...over,
});

test("parses Google's wording", () => {
  assert.equal(toIsoDate("August 31 2026"), "2026-08-31");
  assert.equal(toIsoDate("November 1, 2026"), "2026-11-01");
  assert.deepEqual(parseTargetSdk(TARGET_2026), {
    requirements: [{ since: "2026-08-31", phone: 36, wear: 35, automotive: 35, tv: 34, xr: 34 }],
    existingApps: 35,
    extensionUntil: "2026-11-01",
  });
  assert.equal(parseBillingTable(BILLING).length, 5);
  assert.deepEqual(parsePageSize(PAGES), { blockingFrom: "2027-02-01", appliesFromTargetSdk: 35 });
  assert.deepEqual(parseClosedTesting(TESTERS), { accountsCreatedAfter: "2023-11-13", testers: 12, days: 14 });
  assert.equal(parseLatestAnnouncement("Policy announcement: April 15, 2026 ... Policy announcement: October 29, 2026 ... Policy announcement: July 15, 2026"), "2026-10-29");
});

test("live rules today match the verified baseline with no warnings", () => {
  const r = computeRules(facts(), "2026-11-03");
  assert.equal(r.source, "live");
  assert.equal(r.targetSdk.phone, 36);
  assert.equal(r.billing.minMajor, 8);
  assert.deepEqual(r.billing.next, { version: 9, requiredFrom: "2027-08-31" });
  assert.deepEqual(r.drift, []);
  assert.deepEqual(r.warnings, []);
});

test("deadlines advance by date alone, without a new fetch", () => {
  const r = computeRules(facts(), "2027-11-02");
  assert.equal(r.billing.minMajor, 9, "PBL 8 is blocked after its 2027-11-01 extension");
  const during = computeRules(facts(), "2027-09-15");
  assert.deepEqual(during.billing.extensionOnly, { version: 8, until: "2027-11-01" });
});

test("a newly announced target level is adopted when in force and flagged before that", () => {
  const text = TARGET_2026.replace("Starting August 31 2026", "Starting August 31 2027").replace("Android 16 (API level 36)", "Android 17 (API level 37)");
  const f = facts({ targetSdk: { requirements: [...parseTargetSdk(TARGET_2026).requirements, ...parseTargetSdk(text).requirements] } });
  const before = computeRules(f, "2027-06-01");
  assert.equal(before.targetSdk.phone, 36);
  assert.equal(before.targetSdk.upcoming[0].phone, 37);
  const after = computeRules(f, "2027-09-01");
  assert.equal(after.targetSdk.phone, 37);
  assert.match(after.drift.join(" "), /now requires 37/);
});

test("a misparsed lower value never weakens the rules", () => {
  const f = facts({ targetSdk: { requirements: [{ since: "2026-08-31", phone: 33 }] } });
  const r = computeRules(f, "2026-11-03");
  assert.equal(r.targetSdk.phone, 36);
  assert.match(r.warnings.join(" "), /below the verified 36; kept 36/);
});

test("failures and staleness are reported, not hidden", () => {
  const offline = computeRules(undefined, "2026-11-03");
  assert.equal(offline.source, "baseline");
  assert.match(offline.warnings[0], /Not verified against Google/);

  const old = computeRules(facts({ checkedAt: "2026-10-01T00:00:00Z" }), "2026-11-03", Date.parse("2026-11-03T00:00:00Z"));
  assert.equal(old.source, "cache");
  assert.match(old.warnings.join(" "), /Could not refresh from Google/);

  const partial = computeRules(facts({ errors: { billing: "HTTP 503" } }), "2026-11-03");
  assert.match(partial.warnings.join(" "), /Couldn't verify billing/);
});

test("a policy announcement newer than the review is surfaced", () => {
  const r = computeRules(facts({ latestPolicyAnnouncement: "2027-01-20" }), "2027-01-21");
  assert.equal(r.policy.unreviewed, true);
  assert.match(r.warnings.join(" "), /2027-01-20/);
});
