# One-time setup: Play Console service account

You do this once per Google Play developer account. After it, every app in that account works.

## A. Google Cloud (5 min)
1. Open https://console.cloud.google.com/ and pick or create a project, e.g. "play-console-mcp".
2. Enable these APIs in that project:
   - Google Play Android Developer API: https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com
   - Google Play Developer Reporting API (for vitals): https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com
3. Go to IAM & Admin > Service accounts > **Create service account**.
   - Name: `play-console-mcp`. It needs no Google Cloud roles, so skip the role step.
4. Open the new service account, go to **Keys** > Add key > Create new key > **JSON**. A `.json` file downloads.
   - If key creation is blocked by the org policy `iam.disableServiceAccountKeyCreation`, an org admin has to allow it for this project. Personal Gmail accounts without an organization aren't affected.
5. Copy the service account's email (`play-console-mcp@<project>.iam.gserviceaccount.com`).

## B. Play Console (2 min)
1. Open https://play.google.com/console and go to **Users and permissions** > **Invite new users**.
2. Paste the service-account email.
3. Grant access to the apps you want, either under **App permissions** (per app) or under **Account permissions** (all apps). Typical permissions:
   - View app information and download bulk reports (needed for vitals and reads)
   - Release apps to testing tracks
   - Manage testing tracks and edit tester lists (tester groups and internal app sharing)
   - Release to production, exclude devices, and use Play App Signing
   - Manage store presence (listings and screenshots)
   - Reply to reviews
   - View financial data and Manage orders and subscriptions (only for purchase lookups and refunds)
4. Click **Invite user**. A service account doesn't need to accept the invite. Permissions can take a few minutes to apply.

## C. Hand the key to the MCP server (never to Claude)
Run this yourself. In the Claude Code prompt, the leading `!` runs it as your own shell command; a terminal works too. Claude's shell is not allowed to write the key folder.

```sh
! ~/.claude/skills/play-console/bin/play-console import-key ~/Downloads/<downloaded-key>.json --move
```

It validates the file, stores it as `~/.play-console/creds/play-service-account.json` (mode 0600, outside any project, read-only for Claude's tools), prints only the email, and with `--move` deletes the download.

Then check it: `~/.claude/skills/play-console/bin/play-console status`. Claude's `play_auth_status` then lists the apps the account can see.
