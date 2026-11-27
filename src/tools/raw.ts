import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getAuth } from "../auth.js";
import { API_BASES } from "../config.js";
import { defineTool } from "../util.js";

/** Builds the request URL and guarantees it stays on the chosen Google API base, so the token cannot be sent elsewhere. */
export function buildApiUrl(api: keyof typeof API_BASES, relPath: string): URL {
  const base = new URL(API_BASES[api]);
  const p = relPath.trim();
  if (!p || /^[a-z][a-z0-9+.-]*:\/\//i.test(p) || p.startsWith("/") || p.startsWith("\\") || /(^|\/)\.\.?(\/|$)/.test(p)) {
    throw new Error(`path must be relative to ${API_BASES[api]} (e.g. "applications/com.example.app/edits") with no scheme, leading slash or dot segments.`);
  }
  // "./" keeps a top-level custom method such as "apps:search" from parsing as a URL scheme.
  const url = new URL(`./${p}`, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) {
    throw new Error("Resolved URL left the allowed Google API base; refusing.");
  }
  return url;
}

export function registerRawTools(server: McpServer) {
  defineTool(
    server,
    "play_api_request",
    {
      title: "Raw Play API request",
      description:
        "Escape hatch for any Google Play Developer API v3 or Reporting API v1beta1 endpoint not covered by another tool " +
        "(e.g. creating subscriptions/one-time products, orders.refund, users/grants, data safety, edits:commit). " +
        "path is relative to the API base, e.g. 'applications/com.example.app/subscriptions'. Uploads are not supported here. " +
        "Treat as write-capable: confirm state-changing calls with the user.",
      inputSchema: {
        api: z.enum(["androidpublisher", "playdeveloperreporting"]).default("androidpublisher"),
        method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
        path: z.string().describe("Relative path, e.g. applications/com.example.app/edits/123/tracks"),
        query: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
        body: z.unknown().optional().describe("JSON request body"),
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async ({ api, method, path, query, body }) => {
      const url = buildApiUrl(api, path);
      const res = await getAuth().request({ url: url.toString(), method, params: query, data: body });
      return { status: res.status, data: res.data };
    },
  );
}
