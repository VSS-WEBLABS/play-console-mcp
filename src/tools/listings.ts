import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher } from "../clients.js";
import { readEdit, withEdit } from "../edits.js";
import { assertUploadFile, defineTool, packageName, writeOptions } from "../util.js";

const language = z.string().describe("BCP-47 language code as used by Play, e.g. en-US, de-DE, hi-IN");
const imageType = z
  .enum(["phoneScreenshots", "sevenInchScreenshots", "tenInchScreenshots", "tvScreenshots", "wearScreenshots", "icon", "featureGraphic", "tvBanner"])
  .describe("Play image slot");

function imageMime(file: string): string {
  const lower = file.toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  throw new Error(`Unsupported image type (use PNG or JPEG): ${file}`);
}

export function registerListingTools(server: McpServer) {
  defineTool(
    server,
    "play_get_listings",
    {
      title: "Get store listings",
      description: "Returns store listing text (title, short/full description, video) for one language, or all languages if omitted.",
      inputSchema: { packageName, language: language.optional() },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, language }) =>
      readEdit(packageName, async (editId) => {
        const ap = publisher();
        if (language) return (await ap.edits.listings.get({ packageName, editId, language })).data;
        return (await ap.edits.listings.list({ packageName, editId })).data.listings ?? [];
      }),
  );

  defineTool(
    server,
    "play_update_listing",
    {
      title: "Update store listing text",
      description:
        "Creates or updates the store listing for one language. Only the fields you pass change; the rest are kept. " +
        "Limits: title 30, shortDescription 80, fullDescription 4000 chars.",
      inputSchema: {
        packageName,
        language,
        title: z.string().max(30).optional(),
        shortDescription: z.string().max(80).optional(),
        fullDescription: z.string().max(4000).optional(),
        video: z.string().optional().describe("YouTube URL for the promo video ('' to clear)"),
        ...writeOptions,
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    async (a) => {
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          const ap = publisher();
          let current = {};
          try {
            current = (await ap.edits.listings.get({ packageName: a.packageName, editId, language: a.language })).data;
          } catch (e: any) {
            if (e?.response?.status !== 404) throw e;
          }
          const patch = Object.fromEntries(
            Object.entries({ title: a.title, shortDescription: a.shortDescription, fullDescription: a.fullDescription, video: a.video }).filter(
              ([, v]) => v !== undefined,
            ),
          );
          const { data } = await ap.edits.listings.update({
            packageName: a.packageName,
            editId,
            language: a.language,
            requestBody: { ...current, ...patch, language: a.language },
          });
          return data;
        },
        a,
      );
      return { committed, listing: result };
    },
  );

  defineTool(
    server,
    "play_list_images",
    {
      title: "List store images",
      description: "Lists images (id, url, sha256) in one image slot for one language.",
      inputSchema: { packageName, language, imageType },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, language, imageType }) =>
      readEdit(packageName, async (editId) => (await publisher().edits.images.list({ packageName, editId, language, imageType })).data.images ?? []),
  );

  defineTool(
    server,
    "play_upload_image",
    {
      title: "Upload store images",
      description:
        "Uploads one or more PNG/JPEG files into an image slot (appends; delete old ones first to replace). " +
        "Phone screenshots: 2-8, 16:9 or 9:16, 320-3840px. Feature graphic: 1024x500. Icon: 512x512 PNG.",
      inputSchema: {
        packageName,
        language,
        imageType,
        filePaths: z.array(z.string()).min(1).describe("Absolute paths, uploaded in order"),
        ...writeOptions,
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    async (a) => {
      const files = a.filePaths.map((p) => {
        const f = assertUploadFile(p);
        return { f, mimeType: imageMime(f) };
      });
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          const uploaded = [];
          for (const { f, mimeType } of files) {
            const { data } = await publisher().edits.images.upload({
              packageName: a.packageName,
              editId,
              language: a.language,
              imageType: a.imageType,
              media: { mimeType, body: fs.createReadStream(f) },
            });
            uploaded.push({ file: f, image: data.image });
          }
          return uploaded;
        },
        a,
      );
      return { committed, uploaded: result };
    },
  );

  defineTool(
    server,
    "play_delete_images",
    {
      title: "Delete store images",
      description: "Deletes specific images by id, or every image in the slot when all=true. Confirm with the user first.",
      inputSchema: {
        packageName,
        language,
        imageType,
        imageIds: z.array(z.string()).optional(),
        all: z.boolean().optional().describe("Delete every image in this slot"),
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      if (!a.all && !a.imageIds?.length) throw new Error("Pass imageIds or all=true.");
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          const ap = publisher();
          const base = { packageName: a.packageName, editId, language: a.language, imageType: a.imageType };
          if (a.all) return (await ap.edits.images.deleteall(base)).data.deleted ?? [];
          for (const imageId of a.imageIds!) await ap.edits.images.delete({ ...base, imageId });
          return a.imageIds;
        },
        a,
      );
      return { committed, deleted: result };
    },
  );

  defineTool(
    server,
    "play_get_app_details",
    {
      title: "Get app contact details",
      description: "Returns default language and the public contact email, phone and website shown on the store page.",
      inputSchema: { packageName },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName }) => readEdit(packageName, async (editId) => (await publisher().edits.details.get({ packageName, editId })).data),
  );

  defineTool(
    server,
    "play_update_app_details",
    {
      title: "Update app contact details",
      description: "Updates default language and/or the public contact email, phone, website. Only passed fields change.",
      inputSchema: {
        packageName,
        defaultLanguage: z.string().optional(),
        contactEmail: z.string().email().optional(),
        contactPhone: z.string().optional(),
        contactWebsite: z.string().url().optional(),
        ...writeOptions,
      },
      annotations: { destructiveHint: false, openWorldHint: true },
    },
    async (a) => {
      const patch = Object.fromEntries(
        Object.entries({
          defaultLanguage: a.defaultLanguage,
          contactEmail: a.contactEmail,
          contactPhone: a.contactPhone,
          contactWebsite: a.contactWebsite,
        }).filter(([, v]) => v !== undefined),
      );
      if (!Object.keys(patch).length) throw new Error("Pass at least one field to update.");
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) =>
          (
            await publisher().edits.details.patch({ packageName: a.packageName, editId, requestBody: patch })
          ).data,
        a,
      );
      return { committed, details: result };
    },
  );
}
