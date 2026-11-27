// Live Google Play rules. Re-reads Google's official pages (at most every PLAY_RULES_TTL_HOURS, default 12),
// merges them with the hand-verified baseline, and labels every answer with where it came from, so a
// stale or failed check is reported instead of silently presented as current.
import fs from "node:fs";
import path from "node:path";
import { REPO_ROOT } from "./config.js";
import { BASELINE, SOURCES, type BillingRow } from "./preflight/requirements.js";

const CACHE_FILE = path.join(REPO_ROOT, ".runtime", "rules-cache.json");
const TTL_MS = (Number(process.env.PLAY_RULES_TTL_HOURS) || 12) * 3_600_000;
const FETCH_TIMEOUT_MS = 10_000;
const DEPENDENCIES = ["@googleapis/androidpublisher", "@googleapis/playdeveloperreporting", "google-auth-library", "@modelcontextprotocol/sdk"];

// ---------------------------------------------------------------- parsing (pure)

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DATE = String.raw`[A-Z][a-z]+ \d{1,2},? \d{4}`;

export function toIsoDate(s: string): string | undefined {
  const m = /([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/.exec(s);
  const month = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
  return m && month >= 0 ? `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}` : undefined;
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&#39;|&rsquo;|&#8217;|’/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

export interface TargetSdkFact {
  since: string;
  phone: number;
  wear?: number;
  automotive?: number;
  tv?: number;
  xr?: number;
}

export interface TargetSdkFacts {
  requirements: TargetSdkFact[];
  existingApps?: number;
  extensionUntil?: string;
}

export function parseTargetSdk(text: string): TargetSdkFacts | undefined {
  const requirements: TargetSdkFact[] = [];
  const re = new RegExp(String.raw`Starting (${DATE}):? New apps and app updates must target Android [\d.]+ \(API level (\d+)\) or higher([^.]*)`, "gi");
  for (const m of text.matchAll(re)) {
    const since = toIsoDate(m[1]);
    if (!since) continue;
    const fact: TargetSdkFact = { since, phone: Number(m[2]) };
    // "...except for Wear OS and Android Automotive OS apps, which must target Android 15 (API level 35)..."
    for (const c of m[3].matchAll(/([^;]*?)apps?,? which must target Android [\d.]+ \(API level (\d+)\)/gi)) {
      const level = Number(c[2]);
      if (/Wear OS/i.test(c[1])) fact.wear = level;
      if (/Automotive/i.test(c[1])) fact.automotive = level;
      if (/Android TV/i.test(c[1])) fact.tv = level;
      if (/\bXR\b/.test(c[1])) fact.xr = level;
    }
    requirements.push(fact);
  }
  if (!requirements.length) return undefined;
  const existing = [...text.matchAll(/Existing apps must target Android [\d.]+ \(API level (\d+)\) or higher to remain available/gi)].map((m) => Number(m[1]));
  const extensions = [...text.matchAll(new RegExp(String.raw`request an extension to (${DATE})`, "gi"))].map((m) => toIsoDate(m[1])).filter(Boolean) as string[];
  return {
    requirements,
    ...(existing.length ? { existingApps: Math.max(...existing) } : {}),
    ...(extensions.length ? { extensionUntil: extensions.sort().at(-1) } : {}),
  };
}

/** Rows of the "Support timeline" table: "7 August 31, 2026 November 1, 2026". */
export function parseBillingTable(text: string): BillingRow[] | undefined {
  const rows = new Map<number, BillingRow>();
  for (const m of text.matchAll(/(?:^|\s)(\d{1,2}) ([A-Z][a-z]+ \d{1,2}, \d{4}) ([A-Z][a-z]+ \d{1,2}, \d{4})/g)) {
    const deadline = toIsoDate(m[2]);
    const extension = toIsoDate(m[3]);
    const version = Number(m[1]);
    if (deadline && extension && deadline < extension && version > 0 && version < 50) rows.set(version, { version, deadline, extension });
  }
  return rows.size >= 3 ? [...rows.values()].sort((a, b) => a.version - b.version) : undefined;
}

export function parsePageSize(text: string): { appliesFromTargetSdk?: number; blockingFrom?: string } | undefined {
  const blocking = new RegExp(String.raw`Starting (${DATE}), if your app updates don.t support 16 KB`, "i").exec(text);
  const applies = /apps targeting Android [\d.]+ \(API level (\d+)\) and higher must support 16 KB/i.exec(text);
  const out = {
    ...(blocking && toIsoDate(blocking[1]) ? { blockingFrom: toIsoDate(blocking[1]) } : {}),
    ...(applies ? { appliesFromTargetSdk: Number(applies[1]) } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

export function parseClosedTesting(text: string): { testers?: number; days?: number; accountsCreatedAfter?: string } | undefined {
  const after = new RegExp(String.raw`created after (${DATE})`, "i").exec(text);
  const testers = /(?:minimum of|at least) (\d+) (?:opted-in )?testers/i.exec(text);
  const days = /(?:for at least|preceding|for) (\d+) (?:consecutive |continuous )?days/i.exec(text);
  const out = {
    ...(after && toIsoDate(after[1]) ? { accountsCreatedAfter: toIsoDate(after[1]) } : {}),
    ...(testers ? { testers: Number(testers[1]) } : {}),
    ...(days ? { days: Number(days[1]) } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

export function parseLatestAnnouncement(text: string): string | undefined {
  const dates = [...text.matchAll(new RegExp(String.raw`Policy announcement: (${DATE})`, "g"))].map((m) => toIsoDate(m[1])).filter(Boolean) as string[];
  return dates.sort().at(-1);
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

// ---------------------------------------------------------------- effective rules

export interface LiveFacts {
  checkedAt: string;
  targetSdk?: TargetSdkFacts;
  billing?: BillingRow[];
  pageSize?: { appliesFromTargetSdk?: number; blockingFrom?: string };
  closedTesting?: { testers?: number; days?: number; accountsCreatedAfter?: string };
  latestPolicyAnnouncement?: string;
  dependencies?: { name: string; installed: string; latest: string }[];
  /** Sources that could not be fetched or parsed on the last check. */
  errors: Record<string, string>;
}

export interface Rules {
  today: string;
  /** live = verified against Google within the TTL; cache = an older check (refresh failed); baseline = never verified on this machine. */
  source: "live" | "cache" | "baseline";
  checkedAt?: string;
  baselineVerifiedOn: string;
  targetSdk: { since: string; phone: number; wear: number; automotive: number; tv: number; xr: number; existingApps: number; extensionUntil?: string; upcoming: TargetSdkFact[] };
  billing: { minMajor: number; extensionOnly?: { version: number; until: string }; next?: { version: number; requiredFrom: string } };
  pageSize: { appliesFromTargetSdk: number; blockingFrom: string };
  closedTesting: { testers: number; days: number; accountsCreatedAfter: string };
  policy: { reviewedThrough: string; latestAnnouncement?: string; unreviewed: boolean; url: string };
  outdatedDependencies: { name: string; installed: string; latest: string }[];
  /** Differences between Google's pages and the baseline: update src/preflight/requirements.ts. */
  drift: string[];
  /** Anything that makes these rules less than fully verified. Always show these to the user. */
  warnings: string[];
  sources: typeof SOURCES;
}

function billingMin(table: BillingRow[], today: string): number {
  const blocked = table.filter((r) => today > r.extension).map((r) => r.version);
  return blocked.length ? Math.max(...blocked) + 1 : Math.min(...table.map((r) => r.version));
}

export function computeRules(facts: LiveFacts | undefined, today: string, nowMs = Date.now()): Rules {
  const drift: string[] = [];
  const warnings: string[] = [];
  const ageMs = facts ? nowMs - Date.parse(facts.checkedAt) : Infinity;
  const source: Rules["source"] = !facts ? "baseline" : ageMs <= TTL_MS ? "live" : "cache";

  // Target API: the newest requirement already in force wins; minimums never drop below the baseline.
  const b = BASELINE.targetSdk;
  const reqs = facts?.targetSdk?.requirements ?? [];
  const inForce = reqs.filter((r) => r.since <= today).sort((x, y) => (x.since < y.since ? 1 : -1))[0];
  const upcoming = reqs.filter((r) => r.since > today).sort((x, y) => (x.since < y.since ? -1 : 1));
  const level = (live: number | undefined, base: number, label: string) => {
    if (live !== undefined && live > base) drift.push(`Target API (${label}): Google now requires ${live}; baseline says ${base}.`);
    if (live !== undefined && live < base) warnings.push(`Target API (${label}): Google's page parsed as ${live}, below the verified ${base}; kept ${base}.`);
    return Math.max(live ?? base, base);
  };
  const phone = level(inForce?.phone, b.phone, "phone");
  const targetSdk = {
    since: inForce && inForce.phone >= b.phone ? inForce.since : b.since,
    phone,
    wear: level(inForce?.wear, b.wear, "Wear OS"),
    automotive: level(inForce?.automotive, b.automotive, "Automotive"),
    tv: level(inForce?.tv, b.tv, "TV"),
    xr: level(inForce?.xr, b.xr, "XR"),
    existingApps: level(facts?.targetSdk?.existingApps, b.existingApps, "existing apps"),
    extensionUntil: facts?.targetSdk?.extensionUntil ?? b.extensionUntil,
    upcoming,
  };

  // Billing Library: computed from the deadline table and today's date, so it advances on its own.
  const table = facts?.billing ?? BASELINE.billing;
  const liveMin = billingMin(table, today);
  const baseMin = billingMin(BASELINE.billing, today);
  if (facts?.billing && liveMin !== baseMin) drift.push(`Play Billing Library: Google's table gives minimum ${liveMin} today; baseline gives ${baseMin}.`);
  const minMajor = Math.max(liveMin, baseMin);
  const ext = table.find((r) => r.deadline <= today && today <= r.extension);
  const current = table.find((r) => r.version === minMajor);
  const billing = {
    minMajor,
    ...(ext ? { extensionOnly: { version: ext.version, until: ext.extension } } : {}),
    ...(current && current.deadline > today ? { next: { version: minMajor + 1, requiredFrom: current.deadline } } : {}),
  };

  const bp = BASELINE.pageSize;
  const lp = facts?.pageSize;
  if (lp?.blockingFrom && lp.blockingFrom !== bp.blockingFrom) drift.push(`16 KB page size: Google's page says updates are blocked from ${lp.blockingFrom}; baseline says ${bp.blockingFrom}.`);
  const pageSize = { appliesFromTargetSdk: lp?.appliesFromTargetSdk ?? bp.appliesFromTargetSdk, blockingFrom: lp?.blockingFrom ?? bp.blockingFrom };

  const bc = BASELINE.closedTesting;
  const lc = facts?.closedTesting;
  if (lc?.testers !== undefined && lc.testers !== bc.testers) drift.push(`Closed testing: Google now asks for ${lc.testers} testers; baseline says ${bc.testers}.`);
  if (lc?.days !== undefined && lc.days !== bc.days) drift.push(`Closed testing: Google now asks for ${lc.days} days; baseline says ${bc.days}.`);
  const closedTesting = { testers: lc?.testers ?? bc.testers, days: lc?.days ?? bc.days, accountsCreatedAfter: lc?.accountsCreatedAfter ?? bc.accountsCreatedAfter };

  const latest = facts?.latestPolicyAnnouncement;
  const unreviewed = !!latest && latest > BASELINE.policy.reviewedThrough;
  if (unreviewed) {
    warnings.push(
      `Google published a Play policy announcement on ${latest} that the permission checks don't cover yet (reviewed through ${BASELINE.policy.reviewedThrough}). Read it before relying on declaration advice: ${SOURCES.policyAnnouncements}`,
    );
  }

  if (source === "baseline") {
    const days = Math.floor((nowMs - Date.parse(BASELINE.verifiedOn)) / 86_400_000);
    warnings.push(`Not verified against Google on this machine yet: using the built-in rules verified on ${BASELINE.verifiedOn} (${days} days ago).`);
  } else if (source === "cache") {
    warnings.push(`Could not refresh from Google; using rules checked ${Math.round(ageMs / 3_600_000)} hours ago (${facts!.checkedAt}).`);
  }
  for (const [key, err] of Object.entries(facts?.errors ?? {})) warnings.push(`Couldn't verify ${key} from Google (${err}); using the last verified value.`);

  return {
    today,
    source,
    ...(facts ? { checkedAt: facts.checkedAt } : {}),
    baselineVerifiedOn: BASELINE.verifiedOn,
    targetSdk,
    billing,
    pageSize,
    closedTesting,
    policy: { reviewedThrough: BASELINE.policy.reviewedThrough, ...(latest ? { latestAnnouncement: latest } : {}), unreviewed, url: SOURCES.policyAnnouncements },
    outdatedDependencies: (facts?.dependencies ?? []).filter((d) => compareVersions(d.latest, d.installed) > 0),
    drift,
    warnings,
    sources: SOURCES,
  };
}

// ---------------------------------------------------------------- fetching + cache

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "user-agent": "play-console-mcp (requirements check)", "accept-language": "en" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchFacts(): Promise<LiveFacts> {
  const facts: LiveFacts = { checkedAt: new Date().toISOString(), errors: {} };
  const page = async <K extends keyof LiveFacts>(key: K, url: string, parse: (t: string) => LiveFacts[K] | undefined) => {
    try {
      const value = parse(htmlToText(await fetchText(url)));
      if (value === undefined) facts.errors[key] = "page format changed; could not find the requirement text";
      else facts[key] = value;
    } catch (e) {
      facts.errors[key] = e instanceof Error ? e.message : String(e);
    }
  };
  await Promise.all([
    page("targetSdk", SOURCES.targetSdk, parseTargetSdk),
    page("billing", SOURCES.billing, parseBillingTable),
    page("pageSize", SOURCES.pageSize, parsePageSize),
    page("closedTesting", SOURCES.closedTesting, parseClosedTesting),
    page("latestPolicyAnnouncement", SOURCES.policyAnnouncements, parseLatestAnnouncement),
    (async () => {
      const deps = await Promise.all(
        DEPENDENCIES.map(async (name) => {
          try {
            const installed = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "node_modules", name, "package.json"), "utf8")).version as string;
            const latest = JSON.parse(await fetchText(`https://registry.npmjs.org/${name.replace("/", "%2f")}/latest`)).version as string;
            return { name, installed, latest };
          } catch {
            return undefined;
          }
        }),
      );
      facts.dependencies = deps.filter(Boolean) as { name: string; installed: string; latest: string }[];
    })(),
  ]);
  return facts;
}

let memory: LiveFacts | undefined;
let inflight: Promise<void> | undefined;

function loadCache(): void {
  if (memory) return;
  try {
    memory = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8")) as LiveFacts;
  } catch {
    // no cache yet
  }
}

const todayIso = () => new Date().toISOString().slice(0, 10);

/** Rules from memory/cache/baseline without touching the network. */
export function currentRules(): Rules {
  loadCache();
  return computeRules(memory, todayIso());
}

/** Rules, re-checked against Google first when the last check is older than the TTL (or when forced). */
export async function getRules(opts: { force?: boolean } = {}): Promise<Rules> {
  loadCache();
  const ageMs = memory ? Date.now() - Date.parse(memory.checkedAt) : Infinity;
  if (opts.force || ageMs > TTL_MS) await refresh();
  return currentRules();
}

function refresh(): Promise<void> {
  inflight ??= (async () => {
    try {
      const fresh = await fetchFacts();
      const keys = ["targetSdk", "billing", "pageSize", "closedTesting", "latestPolicyAnnouncement"] as const;
      if (keys.every((k) => fresh[k] === undefined)) return; // offline: keep the previous check and its timestamp
      for (const k of keys) {
        // Keep the last verified value for a source that failed this time; the error stays visible.
        if (fresh[k] === undefined && memory?.[k] !== undefined) (fresh as any)[k] = memory[k];
      }
      memory = fresh;
      fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
      fs.writeFileSync(CACHE_FILE, JSON.stringify(fresh, null, 2));
    } catch {
      // keep whatever we had; currentRules() reports the age
    } finally {
      inflight = undefined;
    }
  })();
  return inflight;
}
