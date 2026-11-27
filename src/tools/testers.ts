import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher } from "../clients.js";
import { readEdit, withEdit } from "../edits.js";
import { defineTool, packageName, trackName, writeOptions } from "../util.js";

export function registerTesterTools(server: McpServer) {
  defineTool(
    server,
    "play_get_testers",
    {
      title: "Get track testers",
      description: "Returns the Google Groups configured as testers on a testing track. (Email-list testers are not exposed by the API.)",
      inputSchema: { packageName, track: trackName },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, track }) =>
      readEdit(packageName, async (editId) => {
        const { data } = await publisher().edits.testers.get({ packageName, editId, track });
        return { track, googleGroups: data.googleGroups ?? [] };
      }),
  );

  defineTool(
    server,
    "play_update_testers",
    {
      title: "Set track testers",
      description: "Replaces the Google Groups list on a testing track. Email-list testers must be managed in the Play Console UI.",
      inputSchema: {
        packageName,
        track: trackName,
        googleGroups: z.array(z.string().email()).describe("Full replacement list of Google Group addresses"),
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) =>
          (await publisher().edits.testers.update({ packageName: a.packageName, editId, track: a.track, requestBody: { googleGroups: a.googleGroups } }))
            .data,
        a,
      );
      return { committed, testers: result };
    },
  );
}
