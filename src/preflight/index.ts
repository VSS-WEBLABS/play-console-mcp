import path from "node:path";
import type { Rules } from "../rules.js";
import { inspectElf } from "./elf.js";
import { attr, attrBool, attrInt, attrString, decodeBinaryXml, decodeBundleConfig, decodeProtoXml, walk, type XmlElement } from "./manifest.js";
import { permissionRule } from "./requirements.js";
import { ZipReader } from "./zip.js";

export type Severity = "blocker" | "warning" | "declaration" | "info";

export interface Finding {
  severity: Severity;
  check: string;
  message: string;
  fix?: string;
}

export interface PreflightReport {
  file: string;
  format: "aab" | "apk";
  verdict: "blocked" | "needs-attention" | "ready";
  packageName?: string;
  versionCode?: number;
  versionName?: string;
  minSdk?: number;
  targetSdk?: number;
  formFactor: "phone" | "wear" | "tv" | "automotive";
  billingLibraryVersion?: string;
  nativeAbis: string[];
  permissions: string[];
  foregroundServiceTypes: string[];
  findings: Finding[];
  /** Where the rules behind these findings came from. Show warnings to the user. */
  rules: Pick<Rules, "source" | "checkedAt" | "baselineVerifiedOn" | "warnings" | "drift" | "sources">;
}

const COMPONENT_TAGS = new Set(["activity", "activity-alias", "service", "receiver"]);
const ABI_64 = new Set(["arm64-v8a", "x86_64"]);
const FGS_FLAGS: [number, string][] = [
  [0x1, "dataSync"], [0x2, "mediaPlayback"], [0x4, "phoneCall"], [0x8, "location"], [0x10, "connectedDevice"],
  [0x20, "mediaProjection"], [0x40, "camera"], [0x80, "microphone"], [0x100, "health"], [0x200, "remoteMessaging"],
  [0x400, "systemExempted"], [0x800, "shortService"], [0x1000, "fileManagement"], [0x2000, "mediaProcessing"], [0x40000000, "specialUse"],
];

/** Checks a build against `rules` (use getRules() so they are verified against Google first). */
export function preflight(filePath: string, rules: Rules): PreflightReport {
  const zip = new ZipReader(filePath);
  try {
    return analyze(zip, filePath, rules);
  } finally {
    zip.close();
  }
}

/** Upcoming deadlines become warnings this many days ahead; before that they are informational. */
const WARN_AHEAD_DAYS = 120;

function analyze(zip: ZipReader, filePath: string, rules: Rules): PreflightReport {
  const today = rules.today;
  const soon = (date: string) => (Date.parse(date) - Date.parse(today)) / 86_400_000 <= WARN_AHEAD_DAYS;
  const isAab = zip.entries.has("base/manifest/AndroidManifest.xml");
  if (!isAab && !zip.entries.has("AndroidManifest.xml")) throw new Error("Not an Android App Bundle or APK (no AndroidManifest.xml found).");
  const findings: Finding[] = [];
  const add = (severity: Severity, check: string, message: string, fix?: string) => findings.push({ severity, check, message, ...(fix ? { fix } : {}) });

  // ---- manifests (base first; feature modules contribute permissions/components)
  const manifestNames = isAab
    ? [...zip.entries.keys()].filter((n) => /^[^/]+\/manifest\/AndroidManifest\.xml$/.test(n)).sort((a, b) => (a.startsWith("base/") ? -1 : b.startsWith("base/") ? 1 : 0))
    : ["AndroidManifest.xml"];
  const manifests: XmlElement[] = [];
  for (const name of manifestNames) {
    const buf = zip.read(name)!;
    const root = isAab ? decodeProtoXml(buf) : decodeBinaryXml(buf);
    if (root?.name === "manifest") manifests.push(root);
  }
  const base = manifests[0];
  if (!base) throw new Error("Could not decode AndroidManifest.xml.");

  const packageName = attrString(base, "package", "");
  const versionCode = attrInt(base, "versionCode");
  const versionName = attrString(base, "versionName");
  const usesSdk = base.children.find((c) => c.name === "uses-sdk");
  const minSdk = usesSdk ? attrInt(usesSdk, "minSdkVersion") : undefined;
  const targetSdk = usesSdk ? (attrInt(usesSdk, "targetSdkVersion") ?? minSdk) : undefined;

  const all = manifests.flatMap((m) => [...walk(m)]);
  const permissions = new Set<string>();
  const features: { name: string; required: boolean }[] = [];
  for (const el of all) {
    if (el.name === "uses-permission" || el.name === "uses-permission-sdk-23") {
      const n = attrString(el, "name");
      if (n) permissions.add(n);
    } else if (el.name === "uses-feature") {
      const n = attrString(el, "name");
      if (n) features.push({ name: n, required: attrBool(el, "required") !== false });
    } else if (el.name === "service") {
      const p = attrString(el, "permission");
      if (p === "android.permission.BIND_VPN_SERVICE" || p === "android.permission.BIND_ACCESSIBILITY_SERVICE") permissions.add(p);
    }
  }

  const hasFeature = (n: string) => features.some((f) => f.name === n && f.required);
  const formFactor: PreflightReport["formFactor"] = hasFeature("android.hardware.type.watch")
    ? "wear"
    : hasFeature("android.hardware.type.automotive")
      ? "automotive"
      : hasFeature("android.software.leanback")
        ? "tv"
        : "phone";

  // ---- target API level
  const t = rules.targetSdk;
  const requiredTarget = t[formFactor];
  const extension =
    t.extensionUntil && today <= t.extensionUntil
      ? ` Apps with an approved extension have until ${t.extensionUntil}.`
      : t.extensionUntil
        ? ` Extensions ended ${t.extensionUntil}.`
        : "";
  if (targetSdk === undefined) {
    add("warning", "targetSdk", "Could not read targetSdkVersion from the manifest.");
  } else if (targetSdk < requiredTarget) {
    add(
      "blocker",
      "targetSdk",
      `targetSdkVersion ${targetSdk} is below the Play minimum of ${requiredTarget} for ${formFactor} apps (required for new apps and updates since ${t.since}).${extension}`,
      `Set targetSdkVersion and compileSdk to ${requiredTarget}+ and test that API level's behavior changes (on Expo/React Native, upgrade to an SDK/RN version whose template targets ${requiredTarget}).`,
    );
  } else {
    add("info", "targetSdk", `targetSdkVersion ${targetSdk} meets the ${formFactor} minimum (${requiredTarget}).`);
  }
  for (const u of t.upcoming) {
    const next = u[formFactor] ?? (formFactor === "phone" ? u.phone : undefined);
    if (next !== undefined && (targetSdk ?? 0) < next) {
      add(soon(u.since) ? "warning" : "info", "targetSdkUpcoming", `Google will require targetSdkVersion ${next} for new apps and updates from ${u.since}.`);
    }
  }

  // ---- application flags
  const app = base.children.find((c) => c.name === "application");
  if (app && attrBool(app, "debuggable")) add("blocker", "debuggable", "android:debuggable=\"true\" — Play rejects debuggable builds.", "Build the release variant (e.g. ./gradlew bundleRelease).");
  if (app && attrBool(app, "testOnly")) add("blocker", "testOnly", "android:testOnly=\"true\" — Play rejects test-only builds.", "Build from the release variant, not a Studio 'Run' build.");

  // ---- exported on components with intent filters (required since targetSdk 31)
  const unexported: string[] = [];
  const fgsTypes = new Set<string>();
  for (const m of manifests) {
    const application = m.children.find((c) => c.name === "application");
    for (const c of application?.children ?? []) {
      if (!COMPONENT_TAGS.has(c.name)) continue;
      if (c.children.some((k) => k.name === "intent-filter") && !attr(c, "exported")) unexported.push(`${c.name} ${attrString(c, "name") ?? "?"}`);
      if (c.name === "service") {
        const t = attr(c, "foregroundServiceType");
        if (t?.value) t.value.split("|").forEach((v) => fgsTypes.add(v.trim()));
        else if (t?.int !== undefined) for (const [bit, n] of FGS_FLAGS) if (t.int & bit) fgsTypes.add(n);
      }
    }
  }
  if (unexported.length && (targetSdk ?? 0) >= 31) {
    add("blocker", "exported", `Components with intent filters but no android:exported: ${unexported.slice(0, 10).join(", ")}${unexported.length > 10 ? ", ..." : ""}.`, "Add android:exported=\"true|false\" to each (check library manifests too).");
  }

  // ---- Play Billing Library version (injected into the manifest by the library)
  let billingVersion: string | undefined;
  for (const el of all) {
    if (el.name === "meta-data" && attrString(el, "name") === "com.google.android.play.billingclient.version") billingVersion = attrString(el, "value");
  }
  if (permissions.has("com.android.vending.BILLING") || billingVersion) {
    const major = billingVersion ? Number.parseInt(billingVersion, 10) : NaN;
    const { minMajor, extensionOnly, next } = rules.billing;
    if (!billingVersion) {
      add(
        "warning",
        "billingLibrary",
        "App requests com.android.vending.BILLING but the Play Billing Library version meta-data is missing (manifest merging may have removed it).",
        `Make sure com.google.android.play.billingclient.version survives manifest merging; Play flags versions below ${minMajor}.`,
      );
    } else if (major < minMajor) {
      add(
        "blocker",
        "billingLibrary",
        `Play Billing Library ${billingVersion} is no longer accepted for new apps/updates (minimum ${minMajor}).`,
        `Upgrade to Billing Library ${minMajor}+. With RevenueCat, upgrade to the SDK major that bundles it (see RevenueCat's changelog).`,
      );
    } else if (extensionOnly && major === extensionOnly.version) {
      add("warning", "billingLibrary", `Play Billing Library ${billingVersion} is only accepted with an approved extension, until ${extensionOnly.until}.`, `Upgrade to ${extensionOnly.version + 1}+.`);
    } else {
      const upcoming = next && major < next.version ? ` Version ${next.version}+ will be required from ${next.requiredFrom}.` : "";
      add(upcoming && soon(next!.requiredFrom) ? "warning" : "info", "billingLibrary", `Play Billing Library ${billingVersion} is accepted today.${upcoming}`);
    }
  }

  // ---- native code: 64-bit, 16 KB ELF alignment, zip alignment
  const libRe = isAab ? /^([^/]+)\/lib\/([^/]+)\/[^/]+\.so$/ : /^lib\/([^/]+)\/[^/]+\.so$/;
  const abis = new Set<string>();
  const unaligned: string[] = [];
  const relro: string[] = [];
  const zipUnaligned: string[] = [];
  for (const [name, entry] of zip.entries) {
    const m = libRe.exec(name);
    if (!m) continue;
    const abi = isAab ? m[2] : m[1];
    abis.add(abi);
    if (!ABI_64.has(abi)) continue;
    const head = zip.readHead(name);
    const elf = head && inspectElf(head);
    if (!elf || elf.bits !== 64) continue;
    if (elf.minLoadAlign !== null && elf.minLoadAlign < 0x4000) unaligned.push(`${name} (align ${elf.minLoadAlign})`);
    if (elf.relroAligned === false) relro.push(name);
    if (!isAab && entry.method === 0 && zip.dataOffset(entry) % 0x4000 !== 0) zipUnaligned.push(name);
  }
  if ((abis.has("armeabi-v7a") || abis.has("armeabi")) && !abis.has("arm64-v8a")) {
    add("blocker", "64bit", "Native code includes 32-bit ARM libraries without arm64-v8a.", "Build arm64-v8a too (abiFilters / reactNativeArchitectures).");
  }
  if (abis.has("x86") && !abis.has("x86_64")) add("warning", "64bit", "x86 libraries without x86_64.", "Add x86_64 or drop x86.");

  const sixteenKbApplies = (targetSdk ?? 0) >= rules.pageSize.appliesFromTargetSdk;
  const sixteenKbSeverity: Severity = today >= rules.pageSize.blockingFrom ? "blocker" : "warning";
  if (unaligned.length) {
    add(
      sixteenKbApplies ? sixteenKbSeverity : "warning",
      "16kbPageSize",
      `${unaligned.length} 64-bit native libraries are not 16 KB ELF-aligned: ${unaligned.slice(0, 8).join(", ")}${unaligned.length > 8 ? ", ..." : ""}. Updates without 16 KB support are blocked from ${rules.pageSize.blockingFrom}.`,
      "Use AGP 8.5.1+ and NDK r28+ (or r27 with -Wl,-z,max-page-size=16384), and update native SDKs/prebuilts to 16 KB-aligned versions.",
    );
  }
  if (relro.length) {
    add("warning", "16kbRelro", `GNU_RELRO not 16 KB aligned (can crash on 16 KB devices): ${relro.slice(0, 5).join(", ")}.`, "Rebuild with NDK r28+ or the 16 KB linker flags; verify with llvm-readelf -Wl.");
  }
  if (zipUnaligned.length) {
    add("warning", "16kbZipAlign", `Uncompressed native libraries not 16 KB zip-aligned: ${zipUnaligned.slice(0, 5).join(", ")}.`, "Use AGP 8.5.1+ or verify with: zipalign -c -P 16 -v 4 app.apk");
  }
  if (isAab && [...abis].some((a) => ABI_64.has(a))) {
    const cfgBuf = zip.read("BundleConfig.pb");
    const cfg = cfgBuf ? decodeBundleConfig(cfgBuf) : undefined;
    if (cfg?.uncompressNativeLibs && cfg.pageAlignment !== 2 && cfg.pageAlignment !== 3) {
      add(
        sixteenKbApplies ? sixteenKbSeverity : "warning",
        "16kbZipAlign",
        "BundleConfig asks for 4 KB zip alignment of uncompressed native libraries, so APKs Play generates won't be 16 KB aligned.",
        "Upgrade the Android Gradle Plugin to 8.5.1+ (check with: bundletool dump config --bundle app.aab | grep alignment).",
      );
    }
  }

  // ---- signing
  if (isAab) {
    const sigs = [...zip.entries.keys()].filter((n) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(n));
    if (!sigs.length) {
      add("blocker", "signing", "The app bundle is not signed.", "Sign the release bundle with your upload key (signingConfigs.release).");
    } else if (sigs.some((n) => zip.read(n)!.includes("Android Debug"))) {
      add("blocker", "signing", "The app bundle is signed with the Android debug key.", "Sign with your upload key; Play rejects debug-signed bundles.");
    }
  } else {
    const cd = zip.centralDirectoryOffset;
    const magic = cd >= 24 ? zip.slice(cd - 16, cd).toString("latin1") : "";
    const hasV1 = [...zip.entries.keys()].some((n) => /^META-INF\/[^/]+\.(RSA|DSA|EC)$/i.test(n));
    if (magic !== "APK Sig Block 42" && !hasV1) {
      add("blocker", "signing", "The APK is not signed.", "Sign it with your upload key (apksigner).");
    } else if (magic === "APK Sig Block 42") {
      const blockSize = Number(zip.slice(cd - 24, cd - 16).readBigUInt64LE(0));
      const block = blockSize < 16 * 1024 * 1024 ? zip.slice(cd - blockSize - 8, cd) : Buffer.alloc(0);
      if (block.includes("Android Debug")) add("blocker", "signing", "The APK is signed with the Android debug key.", "Sign with your upload key.");
    }
    add("info", "format", "APK upload: new apps must use Android App Bundles (.aab); APKs are only accepted for some existing apps.");
  }

  // ---- policy declarations driven by permissions
  for (const p of [...permissions].sort()) {
    const rule = permissionRule(p, targetSdk);
    if (!rule) continue;
    const short = p.replace(/^android\.permission\./, "");
    if (rule.kind === "declaration") add("declaration", `permission:${short}`, rule.note, "Complete it in Play Console > App content before rolling out, or remove the permission.");
    else add(rule.kind === "policy" ? "warning" : "info", `permission:${short}`, rule.note);
  }
  if (fgsTypes.size) add("info", "foregroundServices", `Foreground service types: ${[...fgsTypes].join(", ")}. Each needs a matching FOREGROUND_SERVICE_* permission and a Play Console declaration.`);

  // ---- bundle metadata
  if (isAab) {
    if (zip.entries.has("BUNDLE-METADATA/com.android.tools.build.obfuscation/proguard.map")) add("info", "mapping", "R8 mapping file is embedded in the bundle (Play deobfuscates crashes automatically).");
    if ([...zip.entries.keys()].some((n) => n.startsWith("BUNDLE-METADATA/com.android.tools.build.debugsymbols/"))) add("info", "nativeSymbols", "Native debug symbols are embedded in the bundle.");
  }
  if (targetSdk !== undefined && targetSdk < t.existingApps) {
    add("info", "availability", `Live versions targeting below ${t.existingApps} are hidden from new users on newer Android versions.`);
  }

  // ---- honesty about the rules themselves
  if (rules.policy.unreviewed) {
    add(
      "warning",
      "policyUpdate",
      `Google published a Play policy announcement on ${rules.policy.latestAnnouncement} that these permission checks don't cover yet. Declaration advice may be incomplete until it's reviewed.`,
      `Read ${rules.policy.url} and update src/preflight/requirements.ts (policy.reviewedThrough).`,
    );
  }
  if (rules.source !== "live") {
    add("warning", "rulesUnverified", rules.warnings.find((w) => w.startsWith("Not verified") || w.startsWith("Could not refresh")) ?? "Rules could not be verified against Google just now.");
  }

  const order: Severity[] = ["blocker", "declaration", "warning", "info"];
  findings.sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity));
  const verdict = findings.some((f) => f.severity === "blocker")
    ? "blocked"
    : findings.some((f) => f.severity === "declaration" || f.severity === "warning")
      ? "needs-attention"
      : "ready";

  return {
    file: path.resolve(filePath),
    format: isAab ? "aab" : "apk",
    verdict,
    packageName,
    versionCode,
    versionName,
    minSdk,
    targetSdk,
    formFactor,
    billingLibraryVersion: billingVersion,
    nativeAbis: [...abis].sort(),
    permissions: [...permissions].sort(),
    foregroundServiceTypes: [...fgsTypes],
    findings,
    rules: {
      source: rules.source,
      checkedAt: rules.checkedAt,
      baselineVerifiedOn: rules.baselineVerifiedOn,
      warnings: rules.warnings,
      drift: rules.drift,
      sources: rules.sources,
    },
  };
}
