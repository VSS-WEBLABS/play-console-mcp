// Baseline Google Play requirements, last verified by hand on BASELINE.verifiedOn.
// At runtime src/rules.ts re-reads Google's official pages and overrides these when Google has
// moved on (minimums never go below this baseline). Update this file when drift is reported, and
// set policy.reviewedThrough after reading a new policy announcement.

export const SOURCES = {
  targetSdk: "https://developer.android.com/google/play/requirements/target-sdk?hl=en",
  billing: "https://developer.android.com/google/play/billing/deprecation-faq?hl=en",
  pageSize: "https://developer.android.com/guide/practices/page-sizes?hl=en",
  closedTesting: "https://support.google.com/googleplay/android-developer/answer/14151465?hl=en",
  policyAnnouncements: "https://support.google.com/googleplay/android-developer/announcements/13412212?hl=en",
} as const;

export interface BillingRow {
  version: number;
  /** New apps and updates can't use this version after this date... */
  deadline: string;
  /** ...or after this date with an approved extension. */
  extension: string;
}

export const BASELINE = {
  verifiedOn: "2026-11-03",
  targetSdk: { since: "2026-08-31", phone: 36, wear: 35, automotive: 35, tv: 34, xr: 34, existingApps: 35, extensionUntil: "2026-11-01" },
  billing: [
    { version: 5, deadline: "2024-08-31", extension: "2024-11-01" },
    { version: 6, deadline: "2025-08-31", extension: "2025-11-01" },
    { version: 7, deadline: "2026-08-31", extension: "2026-11-01" },
    { version: 8, deadline: "2027-08-31", extension: "2027-11-01" },
    { version: 9, deadline: "2028-08-31", extension: "2028-11-01" },
  ] as BillingRow[],
  pageSize: { appliesFromTargetSdk: 35, blockingFrom: "2027-02-01" },
  closedTesting: { testers: 12, days: 14, accountsCreatedAfter: "2023-11-13" },
  /** Newest Play policy announcement whose changes are reflected in PERMISSION_RULES and compliance.md. */
  policy: { reviewedThrough: "2026-10-29" },
};

export interface PermissionRule {
  /** declaration = Play Console form needed before release; policy = restricted use, justify in review; datasafety = disclose in Data safety. */
  kind: "declaration" | "policy" | "datasafety";
  note: string;
  /** Only applies when targetSdk >= this. */
  fromTargetSdk?: number;
}

const SMS_CALLLOG: PermissionRule = {
  kind: "declaration",
  note: "SMS & Call Log permissions form: only for default SMS/phone/assistant handlers or approved exceptions. Call-based account verification is no longer an allowed READ_CALL_LOG use (Jul/Oct 2026 policy; fully prohibited after 2027-01-27): use SMS Retriever or the Digital Credentials API.",
};
const MEDIA: PermissionRule = {
  kind: "declaration",
  note: "Photo & video permissions declaration: allowed only when broad media access is core functionality; otherwise remove it and use the Android photo picker.",
};

export const PERMISSION_RULES: Record<string, PermissionRule> = {
  "android.permission.ACCESS_BACKGROUND_LOCATION": {
    kind: "declaration",
    note: "Location permissions declaration + demo video; background location must be core, user-visible functionality. Geofencing is no longer an approved foreground-service use (use the Geofence API).",
  },
  "android.permission.ACCESS_FINE_LOCATION": {
    kind: "declaration",
    fromTargetSdk: 37,
    note: "Apps targeting Android 17+: Play Console declaration explaining why coarse location / the location button is insufficient (mandatory 2027-01-27). Use the location button for one-time requests.",
  },
  "android.permission.READ_MEDIA_IMAGES": MEDIA,
  "android.permission.READ_MEDIA_VIDEO": MEDIA,
  "android.permission.MANAGE_EXTERNAL_STORAGE": { kind: "declaration", note: "All files access declaration; minimum-scope rule applies (use MediaStore/SAF where possible)." },
  "android.permission.QUERY_ALL_PACKAGES": { kind: "declaration", note: "Package visibility declaration; use targeted <queries> instead unless broad visibility is core." },
  "android.permission.REQUEST_INSTALL_PACKAGES": { kind: "declaration", note: "Request install packages declaration; only for apps whose core purpose is installing packages." },
  "android.permission.USE_EXACT_ALARM": { kind: "declaration", note: "Exact alarm declaration; USE_EXACT_ALARM is limited to alarm-clock and calendar apps (others: SCHEDULE_EXACT_ALARM or inexact alarms)." },
  "android.permission.SCHEDULE_EXACT_ALARM": { kind: "policy", note: "Denied by default on Android 14+; must handle denial. Prefer inexact alarms/WorkManager." },
  "android.permission.USE_FULL_SCREEN_INTENT": { kind: "declaration", fromTargetSdk: 34, note: "Full-screen intent declaration; only for calling and alarm apps." },
  "android.permission.READ_SMS": SMS_CALLLOG,
  "android.permission.SEND_SMS": SMS_CALLLOG,
  "android.permission.RECEIVE_SMS": SMS_CALLLOG,
  "android.permission.RECEIVE_MMS": SMS_CALLLOG,
  "android.permission.RECEIVE_WAP_PUSH": SMS_CALLLOG,
  "android.permission.READ_CALL_LOG": SMS_CALLLOG,
  "android.permission.WRITE_CALL_LOG": SMS_CALLLOG,
  "android.permission.PROCESS_OUTGOING_CALLS": SMS_CALLLOG,
  "android.permission.READ_CONTACTS": {
    kind: "declaration",
    fromTargetSdk: 37,
    note: "Contacts permission policy: apps targeting Android 17+ need a Play Console declaration (enforced since 2026-10-28) and may only use READ_CONTACTS when the Contact Picker (Intent.ACTION_PICK_CONTACTS) is insufficient.",
  },
  "android.permission.ACCESS_LOCAL_NETWORK": {
    kind: "declaration",
    fromTargetSdk: 37,
    note: "Local network permission policy (2026-10-29): core-functionality only when system device pickers are insufficient; Play Console declaration for apps targeting Android 17+ (from 2026-11-28).",
  },
  "android.permission.BIND_VPN_SERVICE": { kind: "declaration", note: "VpnService declaration; VPN must be core functionality and meet the VpnService policy." },
  "android.permission.BIND_ACCESSIBILITY_SERVICE": {
    kind: "declaration",
    note: "Accessibility API declaration + prominent disclosure; only isAccessibilityTool=true for genuine accessibility tools.",
  },
  "android.permission.BIND_DEVICE_ADMIN": { kind: "policy", note: "Device admin is restricted; requires clear, core use and disclosure." },
  "android.permission.SYSTEM_ALERT_WINDOW": { kind: "policy", note: "Overlay use must be essential and user-facing; abuse is a common rejection reason." },
  "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS": { kind: "policy", note: "Only for acceptable use cases (Play policy on battery optimization exemptions)." },
  "android.permission.BODY_SENSORS": { kind: "declaration", note: "Health permissions: Health apps declaration / Health Connect requirements apply." },
  "android.permission.BODY_SENSORS_BACKGROUND": { kind: "declaration", note: "Health permissions: Health apps declaration / Health Connect requirements apply." },
  "android.permission.ACTIVITY_RECOGNITION": { kind: "datasafety", note: "Physical activity data: disclose in Data safety." },
  "com.google.android.gms.permission.AD_ID": {
    kind: "declaration",
    note: "Advertising ID declaration (App content) must answer Yes and give the purpose; Data safety must disclose device or other IDs. Usually added by ads/analytics SDKs (remove with tools:node=\"remove\" if unused).",
  },
  "android.permission.CAMERA": { kind: "datasafety", note: "Disclose photos/videos data collection in Data safety if captured data leaves the device." },
  "android.permission.RECORD_AUDIO": { kind: "datasafety", note: "Disclose audio data in Data safety if it leaves the device." },
  "android.permission.ACCESS_COARSE_LOCATION": { kind: "datasafety", note: "Disclose approximate location in Data safety if collected." },
  "android.permission.READ_PHONE_STATE": { kind: "datasafety", note: "Device identifiers: disclose in Data safety; avoid non-resettable IDs." },
  "android.permission.READ_PHONE_NUMBERS": { kind: "datasafety", note: "Phone number: disclose in Data safety." },
  "android.permission.GET_ACCOUNTS": { kind: "datasafety", note: "Account info: disclose in Data safety." },
};

/** Prefix rules for permission families. */
export const PERMISSION_PREFIX_RULES: [string, PermissionRule][] = [
  [
    "android.permission.health.",
    { kind: "declaration", note: "Health Connect: Health apps declaration + permission-specific justification; sensitive health data may not be used for employment/insurance eligibility." },
  ],
  [
    "android.permission.FOREGROUND_SERVICE_",
    {
      kind: "declaration",
      fromTargetSdk: 34,
      note: "Foreground service permissions declaration (with demo video) for each FGS type; geofencing is not an approved use (Geofence API).",
    },
  ],
];

/** Contacts-management permissions other than READ_CONTACTS (Manage Contacts policy, 2026-10-29). */
export const CONTACTS_FAMILY_NOTE =
  "Contacts-management permissions are restricted to core functionality when system pickers are insufficient (Manage Contacts policy, 2026-10-29); check Play Console > App content for a pending declaration.";

export function permissionRule(name: string, targetSdk: number | undefined): PermissionRule | undefined {
  const rule = PERMISSION_RULES[name] ?? PERMISSION_PREFIX_RULES.find(([p]) => name.startsWith(p))?.[1];
  const resolved = rule ?? (name.includes("CONTACTS") ? ({ kind: "policy", note: CONTACTS_FAMILY_NOTE } as PermissionRule) : undefined);
  if (!resolved) return undefined;
  if (resolved.fromTargetSdk !== undefined && targetSdk !== undefined && targetSdk < resolved.fromTargetSdk) {
    // Not yet required at this target level; still worth a heads-up for the next target bump.
    return { ...resolved, kind: resolved.kind === "declaration" ? "policy" : resolved.kind, note: `When you move to targetSdk ${resolved.fromTargetSdk}+: ${resolved.note}` };
  }
  return resolved;
}
