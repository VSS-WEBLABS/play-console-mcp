import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { reporting, type playdeveloperreporting_v1beta1 as rep } from "../clients.js";
import { defineTool, packageName } from "../util.js";

const DEFAULT_METRICS = {
  crashRate: ["crashRate", "userPerceivedCrashRate", "distinctUsers"],
  anrRate: ["anrRate", "userPerceivedAnrRate", "distinctUsers"],
} as const;

function shiftDays(t: rep.Schema$GoogleTypeDateTime, days: number): rep.Schema$GoogleTypeDateTime {
  const d = new Date(Date.UTC(t.year!, t.month! - 1, t.day!) - days * 86_400_000);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), timeZone: t.timeZone };
}

function dateOnly(t: rep.Schema$GoogleTypeDateTime): rep.Schema$GoogleTypeDateTime {
  return { year: t.year, month: t.month, day: t.day, timeZone: t.timeZone };
}

function fmt(t?: rep.Schema$GoogleTypeDateTime) {
  return t ? `${t.year}-${String(t.month).padStart(2, "0")}-${String(t.day).padStart(2, "0")}` : undefined;
}

export function registerVitalsTools(server: McpServer) {
  defineTool(
    server,
    "play_get_vitals",
    {
      title: "Android vitals: crash / ANR rate",
      description:
        "Daily crash or ANR rate from the Play Developer Reporting API, ending at the latest available day. Google's documented overall " +
        "bad-behavior thresholds (developer.android.com/topic/performance/vitals, checked 2026-11) are user-perceived crash rate 1.09% and " +
        "user-perceived ANR rate 0.47%; say they are Google's published thresholds and link that page. Use dimensions (e.g. versionCode) to " +
        "compare releases before raising a rollout.",
      inputSchema: {
        packageName,
        metric: z.enum(["crashRate", "anrRate"]),
        days: z.number().int().min(1).max(90).optional().describe("Window length, default 28"),
        dimensions: z
          .array(z.string())
          .optional()
          .describe("e.g. versionCode, apiLevel, deviceModel, countryCode, deviceType"),
        metrics: z.array(z.string()).optional().describe("Override metric names (default: rate, user-perceived rate, distinctUsers)"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, metric, days, dimensions, metrics }) => {
      const vitals = reporting().vitals;
      const resource = metric === "crashRate" ? vitals.crashrate : vitals.anrrate;
      const name = `apps/${packageName}/${metric}MetricSet`;

      const { data: set } = await resource.get({ name });
      const fresh = set.freshnessInfo?.freshnesses?.find((f) => f.aggregationPeriod === "DAILY")?.latestEndTime;
      if (!fresh) throw new Error("No daily vitals data available yet for this app.");
      const endTime = dateOnly(fresh);
      const startTime = shiftDays(endTime, days ?? 28);

      const { data } = await resource.query({
        name,
        requestBody: {
          timelineSpec: { aggregationPeriod: "DAILY", startTime, endTime },
          metrics: metrics ?? [...DEFAULT_METRICS[metric]],
          dimensions,
          pageSize: 10000,
        },
      });
      const rows = (data.rows ?? []).map((r) => ({
        date: fmt(r.startTime),
        ...Object.fromEntries((r.dimensions ?? []).map((d) => [d.dimension, d.valueLabel ?? d.stringValue ?? d.int64Value])),
        ...Object.fromEntries((r.metrics ?? []).map((m) => [m.metric, m.decimalValue?.value != null ? Number(m.decimalValue.value) : null])),
      }));
      return { metricSet: name, from: fmt(startTime), to: fmt(endTime), rows, nextPageToken: data.nextPageToken };
    },
  );

  defineTool(
    server,
    "play_search_error_issues",
    {
      title: "Android vitals: top crash/ANR clusters",
      description:
        "Searches grouped crash and ANR issues (cause, location, affected users, first/last seen) for triage. " +
        'Examples: filter "errorIssueType = CRASH", orderBy "errorReportCount desc".',
      inputSchema: {
        packageName,
        filter: z.string().optional(),
        orderBy: z.string().optional(),
        pageSize: z.number().int().min(1).max(100).optional(),
        pageToken: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, filter, orderBy, pageSize, pageToken }) => {
      const { data } = await reporting().vitals.errors.issues.search({
        parent: `apps/${packageName}`,
        filter,
        orderBy,
        pageSize: pageSize ?? 20,
        pageToken,
      });
      // Google omits the field entirely when there are no issues; say so explicitly.
      return { errorIssues: data.errorIssues ?? [], nextPageToken: data.nextPageToken ?? undefined };
    },
  );
}
