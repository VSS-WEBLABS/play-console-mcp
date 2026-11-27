import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher } from "../clients.js";
import { defineTool, packageName } from "../util.js";

export function registerPurchaseTools(server: McpServer) {
  defineTool(
    server,
    "play_get_purchase",
    {
      title: "Look up a purchase",
      description: "Verifies a purchase token: kind=subscription uses subscriptionsv2; kind=product needs productId.",
      inputSchema: {
        packageName,
        kind: z.enum(["subscription", "product"]),
        token: z.string().describe("Purchase token from the device / RevenueCat"),
        productId: z.string().optional().describe("Required for kind=product"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, kind, token, productId }) => {
      const p = publisher().purchases;
      if (kind === "subscription") return (await p.subscriptionsv2.get({ packageName, token })).data;
      if (!productId) throw new Error("productId is required for kind=product");
      return (await p.products.get({ packageName, productId, token })).data;
    },
  );

  defineTool(
    server,
    "play_list_voided_purchases",
    {
      title: "List voided purchases",
      description: "Lists refunded/charged-back/cancelled purchases (default: last 30 days).",
      inputSchema: {
        packageName,
        days: z.number().int().min(1).max(30).optional().describe("Look-back window, default 30"),
        includeSubscriptions: z.boolean().optional().describe("Include subscription purchases (type=1). Default true."),
        pageToken: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, days, includeSubscriptions, pageToken }) => {
      // Google rejects a start exactly 30 days back ("must be within [30] days"), so keep a few minutes inside the window.
      const startTime = String(Date.now() - Math.min((days ?? 30) * 86_400_000, 30 * 86_400_000 - 10 * 60_000));
      const { data } = await publisher().purchases.voidedpurchases.list({
        packageName,
        startTime,
        type: includeSubscriptions === false ? 0 : 1,
        maxResults: 1000,
        token: pageToken,
      });
      return data;
    },
  );
}
