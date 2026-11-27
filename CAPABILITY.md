# What this repo can do

A local MCP server plus a Claude Code skill that give Claude full working control of Google Play Console for every app in the developer account, through the official Google Play Developer API v3 and Play Developer Reporting API v1beta1. Claude authenticates as a service account whose key only the server process can read.

Three ways in:

| Entry point | Who uses it | What for |
|---|---|---|
| `mcp__play-console__*` tools (28) | Claude, in any project | Everything below |
| `play-console` skill (`/play-console`) | Claude | The rules and workflows for using the tools safely |
| `play-console` CLI | You, CI | Setup, key import, status, requirements, build preflight |

Claude never needs a package name from you: `play_auth_status` lists every app the account can see, with its display name.

## Play Console, area by area

| Play Console area | What Claude can do | Tools |
|---|---|---|
| **All apps** | Discover every app the service account can access; check access per app | `play_auth_status` |
| **Release › Testing** (internal, closed/alpha, open/beta, custom tracks) | Upload a signed AAB or APK with mapping file and native symbols; create a release on a track with notes; replace or add releases; see every track's releases, version codes and status; find the next free `versionCode` | `play_upload_release`, `play_set_track_release`, `play_list_tracks` |
| **Release › Production** | Promote a testing release to production, as full or staged rollout; raise, halt, resume or complete a staged rollout; set in-app update priority | `play_promote_release`, `play_update_rollout` |
| **Release › Publishing overview / review** | Tell whether a release is a draft, not sent for review, in review, approved but unpublished, rejected, or live | `play_get_release_status` |
| **Release › Internal app sharing** | Upload a build and get a shareable tester link, no review, no version rules | `play_internal_share_upload` |
| **Release › Pre-launch compliance** | Check a build against Google's current requirements before it ever leaves the machine (see "Build compliance gate") | `play_preflight_check`, `play_check_requirements` |
| **Grow › Store presence › Main store listing** | Read and update title, short and full description and promo video, per language, with Play's length limits enforced; list, upload and delete screenshots, icon, feature graphic, TV banner, per language and device slot | `play_get_listings`, `play_update_listing`, `play_list_images`, `play_upload_image`, `play_delete_images` |
| **Grow › Store settings** | Read and update default language and the public contact email, phone and website | `play_get_app_details`, `play_update_app_details` |
| **Release › Testing › Testers** | Read and replace the Google Groups on a testing track | `play_get_testers`, `play_update_testers` |
| **Ratings and reviews** | List recent reviews with text (star rating, device, app version, language, optional translation) and post or replace the public developer reply | `play_list_reviews`, `play_reply_review` |
| **Monetize › Products** | List subscriptions with base plans, offers, state and per-country prices; list one-time products with purchase options and prices; create or change products through the raw API | `play_list_subscriptions`, `play_list_onetime_products`, `play_api_request` |
| **Monetize › Orders** | Verify a purchase token (subscription or one-time product); list refunded, charged-back and cancelled purchases from the last 30 days; refunds and revocations through the raw API | `play_get_purchase`, `play_list_voided_purchases`, `play_api_request` |
| **Quality › Android vitals** | Daily crash rate and ANR rate for up to 90 days, overall or broken down by version code, API level, device, country; the grouped crash and ANR issues with affected users and first/last seen | `play_get_vitals`, `play_search_error_issues` |
| **Policy and programs** | Google's current rules, read live from Google's pages: target API levels per form factor, Billing Library deadline, 16 KB page-size deadline, closed-testing rule, newest policy announcement; the App content forms and account rules an app must satisfy before production | `play_check_requirements`, `reference/compliance.md` |
| **Users and permissions, Data safety, Orders, anything else** | Any endpoint of either API not wrapped above (users and grants, data safety, orders refund, edits, country availability, ...) | `play_api_request` |

## The tools

Every tool returns plain JSON. Write tools commit immediately unless `validateOnly: true`, which has Google validate the change and then discards it. All Play edits for one app run one at a time, so parallel calls don't collide.

### Connection
- **`play_auth_status`** `[packageName?]`: whether a key is installed and accepted by Google, which service account, every app it can access (`apps`), access to one app, runtime health, the key guard's layers (`environment.guard`), and whether the Play rules were verified live just now.

### Compliance
- **`play_check_requirements`** `[refresh]`: Google's current publishing requirements with source, time checked and warnings.
- **`play_preflight_check`** `filePath [packageName, checkPlay]`: inspects a local `.aab`/`.apk`; nothing is uploaded.

### Releases
- **`play_upload_release`** `packageName filePath [mappingFilePath, nativeDebugSymbolsPath, track, status, userFraction, releaseName, releaseNotes[], inAppUpdatePriority 0-5, ackBundleInstallationWarning, skipPreflight, validateOnly, changesNotSentForReview]`: runs the preflight first and refuses on blockers; uploads; optionally creates the release on a track in the same commit.
- **`play_set_track_release`** `packageName track versionCodes[] status [userFraction, releaseName, releaseNotes, inAppUpdatePriority, ...]`: puts already-uploaded version codes on a track. `completed` replaces the track's releases; `inProgress`/`halted` keep the current full release serving everyone else; `draft` keeps live releases.
- **`play_promote_release`** `packageName fromTrack toTrack [versionCodes, status, userFraction, releaseName, releaseNotes, ...]`: copies the source track's newest live release, with its name and notes unless overridden. Production needs an explicit `status`.
- **`play_update_rollout`** `packageName action [track=production, userFraction]`: `set_fraction`, `halt`, `resume` or `complete` the staged release.
- **`play_list_tracks`** `packageName`: tracks, releases, version codes, status, rollout fraction, `highestVersionCode`.
- **`play_get_release_status`** `packageName [track]`: review and publishing state per release.
- **`play_internal_share_upload`** `packageName filePath`: Internal App Sharing link.

Release status values: `completed` (full), `inProgress` (staged, needs `userFraction` between 0 and 1), `halted`, `draft` (required for an app that has never been published).

### Store listing
- **`play_get_listings`** `packageName [language]`: title, short and full description, video, per language.
- **`play_update_listing`** `packageName language [title ≤30, shortDescription ≤80, fullDescription ≤4000, video, ...]`: only the fields passed change.
- **`play_list_images`** / **`play_upload_image`** / **`play_delete_images`** `packageName language imageType`: slots `phoneScreenshots`, `sevenInchScreenshots`, `tenInchScreenshots`, `tvScreenshots`, `wearScreenshots`, `icon`, `featureGraphic`, `tvBanner`. Upload appends PNG/JPEG files in order (phone screenshots: 2–8, 16:9 or 9:16, 320–3840 px; feature graphic 1024×500; icon 512×512 PNG). Delete by id or the whole slot.
- **`play_get_app_details`** / **`play_update_app_details`** `packageName [defaultLanguage, contactEmail, contactPhone, contactWebsite]`.

### Testers
- **`play_get_testers`** / **`play_update_testers`** `packageName track [googleGroups[]]`: Google Groups only; the API does not expose email-list testers.

### Reviews
- **`play_list_reviews`** `packageName [maxResults ≤100, pageToken, translationLanguage]`: reviews with text from roughly the last week (an API limit), with any existing reply.
- **`play_reply_review`** `packageName reviewId replyText ≤350`: public; the skill shows you the text first.

### Monetization and purchases
- **`play_list_subscriptions`** `packageName [productId, showArchived, pageToken, regions]` and **`play_list_onetime_products`** `packageName [productId, pageToken, regions]`: prices for the requested regions (default US) as exact decimals, e.g. `"IN": "800 INR"`, with the count of all regions and which ones are unavailable; `regions: ["all"]` for every country.
- **`play_get_purchase`** `packageName kind token [productId]`: `subscription` uses `purchases.subscriptionsv2`; `product` needs `productId`.
- **`play_list_voided_purchases`** `packageName [days ≤30, includeSubscriptions, pageToken]`.

### Vitals
- **`play_get_vitals`** `packageName metric [days ≤90, dimensions[], metrics[]]`: `crashRate` or `anrRate`, daily, ending at Google's latest available day, with the rate, user-perceived rate and distinct users. Dimensions such as `versionCode`, `apiLevel`, `deviceModel`, `countryCode`, `deviceType`.
- **`play_search_error_issues`** `packageName [filter, orderBy, pageSize ≤100, pageToken]`: grouped crash and ANR clusters, e.g. `filter: "errorIssueType = CRASH"`, `orderBy: "errorReportCount desc"`.

### Anything else
- **`play_api_request`** `method path [api=androidpublisher|playdeveloperreporting, query, body]`: any endpoint of either API, path relative to the API base (`applications/com.example.app/subscriptions`, `apps:search`, ...). Requests can only go to Google's two API hosts; the tool refuses absolute URLs, leading slashes and `..`. Uploads are not supported here. Treated as write-capable.

## Build compliance gate

`play_preflight_check` (and `play_upload_release`, which runs it first) inspects the AAB or APK locally against Google's current requirements, verified live:

- target API level for the app's form factor (phone/tablet, Wear, TV, Automotive, XR), plus any announced upcoming level
- Play Billing Library version, from the `com.google.android.play.billingclient.version` meta-data
- 16 KB page size: ELF LOAD alignment of 64-bit `.so` files, GNU_RELRO, zip alignment, and the bundle's alignment setting
- 64-bit ABIs; `debuggable` and `testOnly`; `android:exported` on components with intent filters
- upload signature: unsigned, or signed with the debug key
- `versionCode` higher than Play's highest for the app (with credentials)
- the app's package matches the app you're uploading to
- permissions that need a Play Console declaration or carry policy conditions: background and fine location, media, contacts, local network, foreground service types, SMS and call log, all-files access, package visibility, install packages, exact alarms, full-screen intent, VPN, accessibility, device admin, overlays, battery optimisation, body sensors and health

Each finding has a severity: **blocker** (fix and rebuild; the upload refuses), **declaration** (the exact App content form to complete before rollout), **warning** (deadlines about four months out), **info**. The verdict is `ready`, `needs-attention` or `blocked`. `skipPreflight: true` exists only for when you explicitly accept the blockers.

`reference/compliance.md` covers what no API can check: the App content forms (privacy policy, app access, ads, content rating, target audience, data safety, advertising ID, account deletion, news, health and finance), account rules (closed-testing requirement for new personal accounts, developer verification, account transfer), monetization rules, and the US state age-verification laws.

## Rules that stay current

Google changes publishing rules several times a year, so the server does not rely on anything written down once:

- `play_check_requirements` re-reads Google's official pages (target API, Billing Library deprecation, 16 KB page sizes, closed testing, policy announcements) at most every 12 hours and caches them in `.runtime/`.
- Deadlines are dates, so a requirement switches on the day it takes effect even without a re-fetch.
- Minimums never fall below the hand-verified baseline in `src/preflight/requirements.ts`; a weaker value parsed from a redesigned page keeps the baseline and raises a warning.
- Every answer is labelled `live`, `cache` (with age) or `baseline` (not verified), with warnings; the skill must pass those on and never quote deadlines from memory.
- If Google posts a policy announcement newer than the last review, every report flags it until the baseline is updated. `drift` lists any requirement Google changed since the baseline.
- `play_auth_status` lists outdated Google/MCP libraries; `play-console update` upgrades them, tests and rolls back on failure.

## Safety rules Claude follows

- **Production** releases, rollout changes, image deletions and public review replies are confirmed with you first; for production the rollout `status` must be given explicitly, and a `validateOnly` dry run is done before the real one.
- **Every upload** passes the compliance gate; blockers stop it.
- **Dry runs**: `validateOnly: true` on every write tool makes Google validate and discard the edit.
- **Rejections**: when Google says a change can't be sent for review automatically, `changesNotSentForReview: true` commits it and you press "Send for review" in Play Console.
- **Compliance facts** come only from `play_check_requirements`, quoted with their source and time.
- **The key** is never read by Claude in any form (see "Key protection").

## Key protection

The service-account key lives in `~/.play-console/creds/` (mode 0600, outside every project) and is read by the MCP server process only. Four verified layers keep Claude's tools away from it: Claude Code's sandbox in strict mode (OS-level read denial for every shell command, no unsandboxed retries), `Read`/`Edit` deny rules for the file tools, a hook that runs before every tool call and blocks any reference to the folder (including globs, split quotes, decode tricks and debugger attach) as well as any edit that would weaken the guard, and an MCP server that never returns key or token material and only talks to Google's API hosts. `play-console status` and `play_auth_status` report the state of each layer. Setup, key import and uninstall are run by you, not Claude. Details in [README › How the key is protected](README.md#how-the-key-is-protected).

## CLI

```sh
play-console status [--package com.your.app]   # key, MCP, skill, guard layers, node, rules freshness, Google auth, app access
play-console requirements [--refresh]          # Google's current rules, verified live
play-console preflight app.aab [--package id]  # check a build; exit code 2 if blocked (usable in CI)
play-console import-key <file.json> [--move]   # validate and install a key; --move deletes the download
play-console remove-key
play-console setup | update | uninstall        # install, upgrade libraries with rollback, or remove the Claude Code integration
```
`play-console` is `~/.claude/skills/play-console/bin/play-console`. From Claude's shell the CLI cannot read the key (by design), so `status` reports it as present but unreadable; Google-facing CLI commands are for you and CI.

## What it cannot do

**Google's APIs don't offer these**, so they're done in the Play Console UI:

- create an app, or upload the very first AAB of a brand-new app
- fill in the App content forms other than Data safety: privacy policy, app access, ads, content rating, target audience, account deletion
- set paid-app pricing, country distribution or Play App Signing settings (per-track country availability can be read, not set)
- manage email-list testers (Google Groups only) or Play Console users beyond what the users/grants API allows
- run pre-launch report device tests

**Data safety is the exception:** `applications.dataSafety` accepts the form's CSV. Export the CSV from Play Console, edit it, and send it with `play_api_request` (`POST applications/<package>/dataSafety`, body `{"safetyLabels": "<CSV contents>"}`).

**Available from Google, but not built in yet:**

- **Full review history.** The Reviews API returns only reviews with text from about the last week. Google's monthly review exports cover every review, including star ratings without text.
- **Installs, ratings, subscriptions, user acquisition, estimated sales and earnings.** The Reporting API covers vitals only. These reports are Google's monthly exports in the developer account's Cloud Storage bucket (`pubsite_prod_rev_…`), which a service account can download with the bulk-reports permission, plus View financial data for sales and earnings. `play_api_request` can't reach them, because it only talks to the two Play API hosts. See the README roadmap.

Permissions the service account needs in Play Console (Users and permissions), by feature:

| Feature | Permission |
|---|---|
| Reads, vitals, app discovery | View app information and download bulk reports |
| Releases to testing tracks | Release apps to testing tracks |
| Production, staged rollouts | Release to production, exclude devices, and use Play App Signing |
| Store listing, images, details | Manage store presence |
| Tester groups, internal app sharing | Manage testing tracks and edit tester lists |
| Review replies | Reply to reviews |
| Purchase lookups, voided purchases, refunds | View financial data; Manage orders and subscriptions |

With **Account permissions** (rather than per app) the service account covers every app in the account, including future ones. A missing permission comes back as a clear hint naming the permission to grant.

## Verified against a real account (2026-11-10)

Checked live, through the MCP server, on a developer account with three apps:

- Discovery of all apps without a package name; publishing-API access to each.
- All read tools: tracks, release status, listings, images, details, testers, reviews, subscriptions, one-time products, vitals, error issues, requirements, preflight on fixture builds.
- All write tools as dry runs (`validateOnly: true`, every result `committed: false`): listing text, app details, screenshot upload, image deletion, track release, promotion between tracks. Guards confirmed: production without explicit status refused, rollout change with no staged release refused, upload of a build for the wrong app refused by the preflight.
- Not exercised, by design: `play_reply_review` and `play_internal_share_upload` have no dry run and act publicly; a real upload and a rollout change need a real build and a live staged rollout.

## Things you can ask Claude

- "Release this build to internal testing." Builds are checked, versionCode is verified against Play, the AAB is uploaded with release notes.
- "Is the update approved yet?" Review state per track.
- "Roll out to 10% of production, then raise it if crashes stay flat." Dry run, confirmation, staged rollout, vitals by version code before each step.
- "Halt the rollout." Immediate halt of the staged release.
- "Fix the Hindi store description and replace the screenshots." Text limits enforced, old images deleted after confirmation, new ones uploaded in order.
- "What do our subscriptions cost in India and the US?" Exact prices per base plan.
- "Is this purchase token valid?" Verified against Google.
- "Reply to this week's reviews." Drafts within 350 characters, posted only after approval.
- "Will this build be accepted by Play?" Full preflight against Google's current rules, with every declaration form named.
- "What changed in Play policy that affects us?" Live requirements, drift since the baseline, and the newest announcement.
