---
name: play-console
description: Google Play Console through the play-console MCP server. Covers uploading AAB/APK builds, releases to internal/closed/open/production tracks, staged rollouts (increase, halt, resume, complete), promoting between tracks, review status, store listing text and screenshots, testers, reviews and replies, subscriptions and one-time products, purchase verification, Android vitals (crash/ANR), and Google Play compliance (target API level, billing library, 16 KB page size, policy declarations) verified live against Google. Use whenever the user mentions Play Console, Google Play, Play Store publishing or policy, releasing or uploading an Android build, internal testing, or the store listing. Also sets up the Play credentials the first time without ever reading the key file.
---

# Google Play Console

Paths below are relative to this skill's base directory (shown when the skill loads). `CLI` means `"<base>/bin/play-console"`.

## Rule 1: never touch the key
- Never Read, cat, grep, copy, open or print anything in the repo's `creds/` folder or any service-account JSON. Deny rules and a hook block this anyway. Don't try to work around them.
- Only the MCP server loads the key. Work through the `mcp__play-console__*` tools and the CLI. Neither prints secrets.
- The key folder `~/.play-console` is off limits in every form: don't read, list, copy, glob or reference it, and never work around a block from the key guard. A block means stop and tell the user what was blocked.
- Setup, key import and uninstall write to protected folders, so the **user** runs them: `! <CLI> …` in the prompt, or a terminal.
- If the user pastes key contents into chat, tell them it is now exposed. They should delete that key in Google Cloud (IAM > Service accounts > Keys), create a new one, and import it.

## Rule 2: never state a Play requirement from memory
Google changes deadlines and policies several times a year. This file deliberately contains no deadlines.
- For any requirement, minimum version or deadline, call `play_check_requirements`. It re-reads Google's official pages, caches the result for up to 12 hours, and returns where each answer came from. Quote its values, with their dates.
- Tell the user how fresh the answer is, every time:
  - `source: "live"`: say it was verified against Google (give `checkedAt`).
  - `source: "cache"` or `"baseline"`: say plainly that it could **not** be verified just now and give the date it was last verified. Don't present it as current.
  - Relay every entry in `warnings`.
- `policy.unreviewed: true`: Google posted a policy announcement that the checks don't cover yet.
  - WebFetch `policy.url`, open the newest announcement, and summarize what affects this app before giving policy or declaration advice.
  - Say the preflight's declaration list may be incomplete until the baseline is updated (see "Keeping it current").
- `drift` is non-empty: Google changed a requirement since the baseline. The tools already enforce Google's new value. Tell the user what changed and offer to update the baseline.
- Policy items the tools can't verify by themselves (permission declarations, account rules, state laws) are in `reference/compliance.md`. Its dates are as of its header. Re-check the source link before relying on any date that matters.

## 1. Connect
- MCP tools may be **deferred**. Load them first with ToolSearch (`+play-console`) before deciding they're missing.
- Only if no `mcp__play-console__*` tools exist, run `CLI setup`. Then tell the user to restart Claude Code or run `/mcp`, and stop until they have.
- Call `play_auth_status`, with the app's `packageName` if you know it.
  - `environment.node.ok: false`: run `CLI setup` (it picks a Node 22+ install), then ask for a restart.
  - `environment.rules.outdatedDependencies`: mention it; `CLI update` upgrades the Google libraries, tests them, and rolls back on failure.
  - `environment.guard.ok: false`: a layer that keeps the key away from Claude is missing. Relay every entry in `problems` and the `fix` (the user runs `CLI setup`, then restarts Claude Code). Say plainly that until then the key is less protected.
  - `configured: false`: go to step 2.
  - `keyAccepted: false`: the key was revoked or deleted. Redo step 2 with a new key.
  - `apps`: every app the service account can access. Keep it for step 3.
  - `apps` empty, or `appAccess.ok: false` (403 or 404): the service account isn't invited, or lacks permission for this app. Give the user the `serviceAccount` email and the Play Console part of `reference/setup-guide.md`. Permission changes can take a few minutes.
  - `appsError` mentioning the Reporting API: enable `playdeveloperreporting.googleapis.com` in the key's Cloud project (setup guide step 2).

## 2. First-time credentials (only when not configured)
1. Walk the user through `reference/setup-guide.md`. Show the steps one short block at a time.
2. Ask for the **path** to the downloaded JSON key (usually `~/Downloads/<project>-<id>.json`). Ask for the path only, never the contents.
3. Ask the user to run the import themselves, since Claude's shell may not write the key folder: `! CLI import-key "<path>" --move`. `--move` deletes the downloaded copy, so drop it if the user wants to keep the file. The output shows only the email and project.
4. Call `play_auth_status` again. No restart is needed.

## 3. Find the packageName
Don't ask the user for it. Use the `apps` list from `play_auth_status`:
- Only one app: use it.
- The user named an app ("my recipe app"): match it against `displayName`.
- Working in an app's repo: read its ID and confirm it is in `apps`.
  - Native/Flutter/RN: `applicationId` in `android/app/build.gradle(.kts)`, or `app/build.gradle(.kts)`
  - Expo: `expo.android.package` in `app.json` or `app.config.*`
  - Capacitor: `appId` in `capacitor.config.*`

Ask only when the request still matches several apps, and offer the matching display names to pick from. A brand-new app that has never been created in Play Console won't be in `apps`; read its ID from the project.

## 4. Compliance gate (every upload, never skip)
1. Run `play_preflight_check` on the built file. `play_upload_release` runs the same check and refuses on blockers.
2. Report the result in this order:
   - **Blockers**: they must be fixed and the app rebuilt before uploading. Give each one's `fix`.
   - **Declarations**: name the exact Play Console > App content form to complete before rollout.
   - **Warnings**: upcoming deadlines turn into warnings about four months ahead.
   - `report.rules`: where the rules came from, plus its warnings (Rule 2).
3. Only pass `skipPreflight: true` if the user explicitly accepts the risk after hearing the blockers.
4. Before an app's **first production release**, go through `reference/compliance.md` with the user. It covers the App content forms and account-level rules (closed testing, developer verification, age-signal laws) that no API can check.

## 5. Workflows
**Ship a build to internal testing**
1. Build a signed release AAB with the project's own tooling, e.g. `./gradlew bundleRelease`, `flutter build appbundle` or `eas build -p android`.
2. Bump `versionCode` above `highestVersionCode` from `play_list_tracks`.
3. Run the compliance gate (step 4).
4. Call `play_upload_release` with `filePath`, `track: "internal"`, and `mappingFilePath` if R8 produced a `mapping.txt` and the build isn't an AAB (AABs embed it). Add release notes if the user gave any.

**Go to production**
1. Check `play_get_vitals` (crashRate and anrRate, with `dimensions: ["versionCode"]`) on the testing build.
2. Propose a staged rollout and get explicit approval, e.g. 10% (`userFraction: 0.1`).
3. Call `play_promote_release` with `fromTrack: "internal"`, `toTrack: "production"`, `status: "inProgress"`, `userFraction`. Do a dry run with `validateOnly: true` first.
4. Track review with `play_get_release_status` ("in review", "approved, not published", "rejected", "published").
5. To change the rollout later, use `play_update_rollout` with `set_fraction`, `halt`, `resume` or `complete`. Re-check vitals before raising it, against Android vitals' bad-behavior thresholds (see the `play_get_vitals` description).

**Store listing**
- `play_get_listings`, then `play_update_listing` per language. Only changed fields are sent. The tool enforces Play's text limits.
- Screenshots: `play_list_images`, then `play_delete_images` (confirm first), then `play_upload_image`.

**Reviews**
- Use `play_list_reviews` (the API only returns recent reviews). Draft replies within the tool's character limit, in the review's language.
- Show the drafts and post them with `play_reply_review` only after approval.

**Other**
- `play_get_testers` and `play_update_testers` (Google Groups only).
- `play_list_subscriptions` and `play_list_onetime_products`.
- `play_get_purchase` and `play_list_voided_purchases`.
- `play_search_error_issues` for top crash clusters.
- `play_internal_share_upload` for a quick tester link.
- Anything else, such as creating products, refunds, users and grants, or data safety: use `play_api_request` with a path relative to the API base. Treat it as write-capable. For in-app product setup, prefer RevenueCat's tools when the project uses RevenueCat.

## 6. Safety
- **Always get explicit approval for:** any production change, rollout increases or completion, halts, deleting images, replacing testers, and posting review replies.
- Write tools commit immediately. Pass `validateOnly: true` to dry-run, then repeat without it.
- If a commit fails with "changes cannot be sent for review automatically", retry with `changesNotSentForReview: true`. Then tell the user to press "Send for review" in Play Console.
- A never-published (draft) app only accepts `status: "draft"` releases.
- Error results include a `hint`. Requirement numbers in hints come from the live rules and say whether they were verified.

## 7. What the API cannot do (send the user to https://play.google.com/console)
- Create a new app. If the API says "Package not found" for a brand-new app, upload its first AAB by hand in Play Console, then retry.
- The App content forms: content rating, target audience, ads, data safety (the raw API can upload a CSV), app access, and permission declarations. Also pricing and countries, and app signing setup.
- Email-list testers, and applying for production access (personal accounts must meet the closed-testing rule from `play_check_requirements`).

## Keeping it current (when drift or an unreviewed announcement is reported)
1. Read the changed Google page or the new announcement.
2. Update `src/preflight/requirements.ts`:
   - the `BASELINE` values and `verifiedOn`
   - `policy.reviewedThrough` (the date of the newest announcement you have reviewed)
   - `PERMISSION_RULES` for any new or changed declaration
3. Update `reference/compliance.md` to match.
4. Run `npm test` in the repo, then `CLI setup`. Show the user the diff before committing.
