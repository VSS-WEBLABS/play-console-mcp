import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher, type androidpublisher_v3 } from "../clients.js";
import { defineTool, packageName } from "../util.js";

function toIso(t?: androidpublisher_v3.Schema$Timestamp | null): string | undefined {
  return t?.seconds ? new Date(Number(t.seconds) * 1000).toISOString() : undefined;
}

function compact(r: androidpublisher_v3.Schema$Review) {
  const user = r.comments?.find((c) => c.userComment)?.userComment;
  const dev = r.comments?.find((c) => c.developerComment)?.developerComment;
  return {
    reviewId: r.reviewId,
    author: r.authorName,
    stars: user?.starRating,
    text: user?.text?.trim(),
    originalText: user?.originalText?.trim() || undefined,
    language: user?.reviewerLanguage,
    lastModified: toIso(user?.lastModified),
    appVersion: user?.appVersionName ?? user?.appVersionCode,
    device: user?.deviceMetadata?.productName ?? user?.device,
    androidOs: user?.androidOsVersion,
    reply: dev ? { text: dev.text, lastModified: toIso(dev.lastModified) } : undefined,
  };
}

export function registerReviewTools(server: McpServer) {
  defineTool(
    server,
    "play_list_reviews",
    {
      title: "List recent reviews",
      description:
        "Lists reviews that have text, from roughly the last week (an API limit; older reviews and ratings without text are in Play Console and Google's monthly review exports). Returns a compact form with any existing reply.",
      inputSchema: {
        packageName,
        maxResults: z.number().int().min(1).max(100).optional(),
        translationLanguage: z.string().optional().describe("Translate review text to this language, e.g. en"),
        pageToken: z.string().optional(),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, maxResults, translationLanguage, pageToken }) => {
      const { data } = await publisher().reviews.list({ packageName, maxResults, translationLanguage, token: pageToken });
      return { reviews: (data.reviews ?? []).map(compact), nextPageToken: data.tokenPagination?.nextPageToken };
    },
  );

  defineTool(
    server,
    "play_reply_review",
    {
      title: "Reply to a review",
      description: "Posts (or replaces) the public developer reply on a review. Max 350 chars. Show the user the exact text and get approval first.",
      inputSchema: { packageName, reviewId: z.string(), replyText: z.string().min(1).max(350) },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async ({ packageName, reviewId, replyText }) => (await publisher().reviews.reply({ packageName, reviewId, requestBody: { replyText } })).data,
  );
}
