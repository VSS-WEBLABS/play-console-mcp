import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher } from "../clients.js";
import { defineTool, packageName } from "../util.js";

const REGIONAL_KEYS = new Set(["regionalConfigs", "regionalPricingAndAvailabilityConfigs"]);

const regions = z
  .array(z.string())
  .optional()
  .describe("Region codes whose prices to include, e.g. ['US','IN'], or ['all']. Default ['US']; other regions are only counted.");

type Money = { currencyCode?: string | null; units?: string | null; nanos?: number | null };

/** Exact decimal price, e.g. { units: "31", nanos: 990000000, currencyCode: "AED" } -> "31.99 AED". */
export function formatMoney(p?: Money | null): string | undefined {
  if (!p?.currencyCode) return undefined;
  const fraction = p.nanos ? "." + String(Math.abs(p.nanos)).padStart(9, "0").replace(/0+$/, "") : "";
  return `${p.units ?? "0"}${fraction} ${p.currencyCode}`;
}

/**
 * Play returns a full object per country (~170 per base plan or purchase option), which overflows the tool output.
 * Each list becomes { regionCount, prices: { US: "8.99 USD" }, notAvailable } for the requested regions (null = all).
 */
export function compactRegions(value: unknown, wanted: Set<string> | null): unknown {
  if (Array.isArray(value)) return value.map((v) => compactRegions(v, wanted));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => {
      if (!REGIONAL_KEYS.has(k) || !Array.isArray(v)) return [k, compactRegions(v, wanted)];
      const prices: Record<string, string | undefined> = {};
      const notAvailable: string[] = [];
      for (const c of v as any[]) {
        const code = String(c?.regionCode ?? "").toUpperCase();
        if (c?.newSubscriberAvailability === false || (c?.availability && c.availability !== "AVAILABLE")) notAvailable.push(code);
        if (!wanted || wanted.has(code)) prices[code] = formatMoney(c?.price);
      }
      return [k, { regionCount: v.length, prices, ...(notAvailable.length ? { notAvailable } : {}) }];
    }),
  );
}

function regionFilter(list?: string[]): Set<string> | null {
  const codes = (list?.length ? list : ["US"]).map((r) => r.toUpperCase());
  return codes.includes("ALL") ? null : new Set(codes);
}

export function registerMonetizationTools(server: McpServer) {
  defineTool(
    server,
    "play_list_subscriptions",
    {
      title: "List subscriptions",
      description:
        "Lists subscription products with base plans, or returns one when productId is given. Prices are shown for the requested regions " +
        "(default US) with a count of the rest; pass regions ['all'] for every country's price.",
      inputSchema: {
        packageName,
        productId: z.string().optional(),
        showArchived: z.boolean().optional(),
        pageToken: z.string().optional(),
        regions,
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, productId, showArchived, pageToken, regions }) => {
      const subs = publisher().monetization.subscriptions;
      const wanted = regionFilter(regions);
      if (productId) return compactRegions((await subs.get({ packageName, productId })).data, wanted);
      // An app with no subscriptions gets 204 No Content (data is "").
      const { data } = await subs.list({ packageName, showArchived, pageToken, pageSize: 100 });
      return { subscriptions: compactRegions(data?.subscriptions ?? [], wanted), nextPageToken: data?.nextPageToken ?? undefined };
    },
  );

  defineTool(
    server,
    "play_list_onetime_products",
    {
      title: "List one-time products",
      description:
        "Lists one-time (in-app) products with purchase options, or returns one when productId is given. Prices are shown for the requested " +
        "regions (default US) with a count of the rest; pass regions ['all'] for every country's price.",
      inputSchema: { packageName, productId: z.string().optional(), pageToken: z.string().optional(), regions },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, productId, pageToken, regions }) => {
      const otp = publisher().monetization.onetimeproducts;
      const wanted = regionFilter(regions);
      if (productId) return compactRegions((await otp.get({ packageName, productId })).data, wanted);
      const { data } = await otp.list({ packageName, pageToken, pageSize: 100 });
      return { oneTimeProducts: compactRegions(data?.oneTimeProducts ?? [], wanted), nextPageToken: data?.nextPageToken ?? undefined };
    },
  );
}
