# Google Play compliance reference

**As of 2026-11-03**, covering policy announcements through **2026-10-29**.

- The target API level, Play Billing Library minimum, 16 KB page-size deadline and closed-testing rule are **verified live** by `play_check_requirements`. Use its numbers, not this file's.
- Everything else here comes from Google's policy pages and can't be checked automatically. Each item links its source.
- If `play_check_requirements` reports `policy.unreviewed`, read the newer announcement first. It may change anything below.

## Checked automatically on every build (`play_preflight_check`)
- Target API level for the app's form factor, plus any announced upcoming level
- Play Billing Library version, read from the `com.google.android.play.billingclient.version` meta-data
- 16 KB page size: ELF LOAD alignment of 64-bit `.so` files, GNU_RELRO, zip alignment, and the bundle's alignment setting
- 64-bit ABIs, `debuggable` / `testOnly`, and `android:exported` on components with intent filters
- Upload signature (unsigned, or signed with the debug key)
- versionCode higher than Play's highest (needs credentials)
- Permissions that need a Play Console declaration (table below)

## App content forms (Play Console > Policy and programs > App content)
Every app must complete these before its first production release. The App content page shows what is still pending.

| Form | Notes |
|---|---|
| Privacy policy | Required for all apps |
| App access | Give reviewers a working login if any feature is behind sign-in |
| Ads | Does the app show ads |
| Content rating | IARC questionnaire; unrated apps are not allowed (Jul 2026 clarification) |
| Target audience and content | If it includes children, the Families policy applies (no anonymous or random chat for kids since 2026-08-14) |
| Data safety | Must match what the app and its SDKs actually collect (including AI integrations, per the Jul 2026 clarification) |
| Advertising ID | Answer Yes if the build has `com.google.android.gms.permission.AD_ID` |
| Account deletion | If users can create accounts: in-app deletion plus a web link, declared in Data safety |
| News apps | Self-declaration if applicable (required since 2026-05-27) |
| Health / Financial features / Government apps | Answer if prompted; health data may not be used for employment or insurance eligibility (Apr 2026) |

## Permission declarations (also flagged by the preflight)
| Permission(s) | What Play requires |
|---|---|
| `ACCESS_BACKGROUND_LOCATION` | Location declaration plus a video. Geofencing is no longer an approved foreground-service use (use the Geofence API; Apr 2026) |
| `ACCESS_FINE_LOCATION` | Apps targeting 37+: a declaration explaining why coarse location or the location button is insufficient (mandatory 2027-01-27; Oct 2026) |
| `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO` | Only if broad media access is core functionality; otherwise use the photo picker |
| `READ_CONTACTS` | Apps targeting 37+: declaration; use the Contact Picker when it's enough (Apr 2026, enforced 2026-10-28) |
| Contacts-management permission | Restricted to core functionality, with a declaration (Oct 2026; compliance from 2026-11-28) |
| `ACCESS_LOCAL_NETWORK` | Apps targeting 37+: declaration; prefer system device pickers (Oct 2026; from 2026-11-28) |
| `FOREGROUND_SERVICE_*` | Foreground service declaration with a video for each type (target 34+) |
| SMS / Call Log group | Default-handler apps only. Call-based account verification is no longer allowed (Jul 2026; fully prohibited after 2027-01-27) |
| `MANAGE_EXTERNAL_STORAGE`, `QUERY_ALL_PACKAGES`, `REQUEST_INSTALL_PACKAGES`, `USE_EXACT_ALARM`, `USE_FULL_SCREEN_INTENT`, VpnService, Accessibility API, Health Connect | Each has its own declaration form and core-use test |

## Account-level rules
- **Closed testing:** personal accounts created after the cutoff need N engaged testers for M days before production access. Get N, M and the cutoff from `play_check_requirements`. Google also rejects tests with too little real engagement.
- **Android developer verification:** most Play apps were registered automatically. Check the Play Console Home page for any registration prompt; unregistered apps face removal (Jul 2026). Enforcement for installs from any source began 2026-09-30 in BR, ID, SG and TH, with a global rollout from 2027.
- **Account transfer:** only through Play Console's "Transfer ownership" flow (Apr 2026).

## Monetization
- Digital goods use Google Play Billing by default. In the US, UK and EEA, the external-content-links and alternative-billing programs need enrollment and carry service fees. Reporting and fees apply since 2026-07-22 ([details](https://support.google.com/googleplay/android-developer/answer/15582165?hl=en)).
- Subscriptions with ongoing eligibility-based discounts must disclose the criteria, the verification process and the price after eligibility ends (Oct 2026; from 2026-11-28).
- Payments policy guidance also covers purchases made through AI or agentic experiences (Oct 2026). Apps exposing AppFunctions must not deceive or manipulate AI agents (from 2026-11-28).

## US state age-verification laws
- Texas SB 2420 is in effect after the Fifth Circuit stayed the injunction (June 2026; a Supreme Court application is pending). Utah applies from 2026-05-07 and Louisiana from 2026-07-01.
- Google doesn't mandate the Play Age Signals API, but these laws may require you to:
  - read users' age range and parental-approval status from the store
  - notify Play of "significant changes" in Play Console
  - assign age ratings to SKUs (Texas)

  Review the laws yourself ([Google's guidance](https://support.google.com/googleplay/android-developer/answer/16569691?hl=en)).

## Sources
- Policy announcements (newest first): https://support.google.com/googleplay/android-developer/announcements/13412212
  - [Apr 15, 2026](https://support.google.com/googleplay/android-developer/answer/16926792?hl=en)
  - [Jul 15, 2026](https://support.google.com/googleplay/android-developer/answer/17134731?hl=en)
  - [Oct 29, 2026](https://support.google.com/googleplay/android-developer/answer/18100766?hl=en)
- Contacts policy: https://support.google.com/googleplay/android-developer/answer/16935362?hl=en
- Developer verification for Play developers: https://developer.android.com/developer-verification/guides/google-play-console
- Verified live by the tools: target API, Billing Library, 16 KB pages, closed testing (URLs in `play_check_requirements` → `sources`)
