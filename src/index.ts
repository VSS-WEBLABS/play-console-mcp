#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { registerListingTools } from "./tools/listings.js";
import { registerMonetizationTools } from "./tools/monetization.js";
import { registerPreflightTools } from "./tools/preflight.js";
import { registerPurchaseTools } from "./tools/purchases.js";
import { registerRawTools } from "./tools/raw.js";
import { registerReleaseTools } from "./tools/releases.js";
import { registerReviewTools } from "./tools/reviews.js";
import { registerStatusTools } from "./tools/status.js";
import { registerTesterTools } from "./tools/testers.js";
import { registerVitalsTools } from "./tools/vitals.js";
import { getRules } from "./rules.js";

const server = new McpServer(
  { name: "play-console", version: "0.3.0" },
  {
    instructions:
      "Google Play Console tools. Call play_auth_status first. Never read the service-account key file; credentials are loaded only by this server. " +
      "For any Play requirement or deadline, call play_check_requirements (verified live against Google) and quote it with its source; never answer from memory. " +
      "Run play_preflight_check on every build before uploading (play_upload_release also gates on it). Relay rules warnings to the user. " +
      "Write tools commit immediately unless validateOnly=true; confirm production releases, rollout changes, deletions and public review replies with the user.",
  },
);

// Warm the live rules cache in the background so the first tool call doesn't wait on Google's pages.
void getRules().catch(() => undefined);

registerStatusTools(server);
registerPreflightTools(server);
registerReleaseTools(server);
registerListingTools(server);
registerTesterTools(server);
registerReviewTools(server);
registerMonetizationTools(server);
registerPurchaseTools(server);
registerVitalsTools(server);
registerRawTools(server);

await server.connect(new StdioServerTransport());
console.error(`play-console MCP server running on stdio (node ${process.versions.node})`);
