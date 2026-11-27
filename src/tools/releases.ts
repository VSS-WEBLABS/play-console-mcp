import fs from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { publisher, type androidpublisher_v3 } from "../clients.js";
import { highestVersionCode, readEdit, withEdit } from "../edits.js";
import { preflight } from "../preflight/index.js";
import { getRules } from "../rules.js";
import { assertUploadFile, defineTool, describeError, packageName, releaseNotes, trackName, writeOptions } from "../util.js";
import { packageMismatch } from "./preflight.js";

type TrackRelease = androidpublisher_v3.Schema$TrackRelease;

const releaseStatus = z
  .enum(["draft", "inProgress", "halted", "completed"])
  .describe("completed = full rollout; inProgress = staged rollout (needs userFraction); halted; draft (required for never-published apps)");
const userFraction = z.number().gt(0).lt(1).optional().describe("Staged rollout fraction, e.g. 0.1 for 10%. Required for inProgress/halted.");
const inAppUpdatePriority = z.number().int().min(0).max(5).optional().describe("In-app update priority 0-5");

interface ReleaseSpec {
  versionCodes: (string | number)[];
  status: TrackRelease["status"];
  userFraction?: number;
  name?: string;
  releaseNotes?: { language: string; text: string }[];
  inAppUpdatePriority?: number;
}

function buildRelease(spec: ReleaseSpec): TrackRelease {
  if ((spec.status === "inProgress" || spec.status === "halted") && spec.userFraction === undefined) {
    throw new Error(`status "${spec.status}" requires userFraction (0 < f < 1).`);
  }
  return {
    versionCodes: spec.versionCodes.map(String),
    status: spec.status,
    ...(spec.status === "inProgress" || spec.status === "halted" ? { userFraction: spec.userFraction } : {}),
    ...(spec.name ? { name: spec.name } : {}),
    ...(spec.releaseNotes?.length ? { releaseNotes: spec.releaseNotes } : {}),
    ...(spec.inAppUpdatePriority !== undefined ? { inAppUpdatePriority: spec.inAppUpdatePriority } : {}),
  };
}

/**
 * Combines a new release with what is already on the track:
 * - completed replaces everything;
 * - inProgress/halted keeps the current completed release (it keeps serving the remaining users);
 * - draft keeps the live releases and replaces older drafts.
 */
function mergeReleases(existing: TrackRelease[], next: TrackRelease): TrackRelease[] {
  const codes = new Set(next.versionCodes ?? []);
  const others = existing.filter((r) => !(r.versionCodes ?? []).some((c) => codes.has(c)));
  if (next.status === "completed") return [next];
  if (next.status === "inProgress" || next.status === "halted") {
    return [...others.filter((r) => r.status === "completed"), next];
  }
  return [...others.filter((r) => r.status !== "draft"), next];
}

async function getTrackReleases(packageName: string, editId: string, track: string): Promise<TrackRelease[]> {
  try {
    const { data } = await publisher().edits.tracks.get({ packageName, editId, track });
    return data.releases ?? [];
  } catch (e: any) {
    if (e?.response?.status === 404) return [];
    throw e;
  }
}

async function putTrack(packageName: string, editId: string, track: string, releases: TrackRelease[]) {
  const { data } = await publisher().edits.tracks.update({ packageName, editId, track, requestBody: { track, releases } });
  return data;
}

function requireStatusForProduction(track: string | undefined, status: string | undefined) {
  if (track === "production" && !status) {
    throw new Error("status must be given explicitly for the production track (confirm the rollout plan with the user first).");
  }
}

/** Runs the local compliance preflight; throws on blockers unless skipped. Returns a summary for the tool result. */
async function gateUpload(file: string, pkg: string, skip: boolean | undefined) {
  const rules = await getRules();
  let report;
  try {
    report = preflight(file, rules);
  } catch (e) {
    return { error: `Preflight could not inspect the file: ${describeError(e).error}` };
  }
  const mismatch = packageMismatch(report, pkg);
  if (mismatch) report.findings.unshift(mismatch);
  const blockers = report.findings.filter((f) => f.severity === "blocker");
  if (blockers.length && !skip) {
    throw new Error(
      `Preflight blocked the upload (${blockers.length} blocker${blockers.length > 1 ? "s" : ""}):\n` +
        blockers.map((b) => `- [${b.check}] ${b.message}${b.fix ? ` Fix: ${b.fix}` : ""}`).join("\n") +
        "\nFix these and rebuild. Pass skipPreflight: true only if the user explicitly accepts the risk.",
    );
  }
  return {
    verdict: blockers.length ? "blocked (skipped by request)" : report.verdict,
    declarations: report.findings.filter((f) => f.severity === "declaration").map((f) => `${f.check}: ${f.message}`),
    warnings: report.findings.filter((f) => f.severity === "warning" || f.severity === "blocker").map((f) => `${f.check}: ${f.message}`),
    rules: { source: report.rules.source, checkedAt: report.rules.checkedAt },
  };
}

const LIFECYCLE: Record<string, string> = {
  RELEASE_LIFECYCLE_STATE_DRAFT: "draft (editable, not submitted)",
  RELEASE_LIFECYCLE_STATE_NOT_SENT_FOR_REVIEW: "ready but NOT sent for review (send it in Play Console > Publishing overview)",
  RELEASE_LIFECYCLE_STATE_IN_REVIEW: "in review",
  RELEASE_LIFECYCLE_STATE_APPROVED_NOT_PUBLISHED: "approved, waiting to be published (managed publishing: publish it in Play Console)",
  RELEASE_LIFECYCLE_STATE_NOT_APPROVED: "REJECTED in review (see Play Console > Policy status / Inbox)",
  RELEASE_LIFECYCLE_STATE_PUBLISHED: "published (fully or partially rolled out, or halted)",
};

export function registerReleaseTools(server: McpServer) {
  defineTool(
    server,
    "play_list_tracks",
    {
      title: "List tracks and releases",
      description:
        "Lists every track (internal, alpha, beta, production, custom) with its releases, version codes, status and rollout fraction, " +
        "plus highestVersionCode (the next upload's versionCode must be higher).",
      inputSchema: { packageName },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName }) =>
      readEdit(packageName, async (editId) => {
        const [{ data }, highest] = await Promise.all([publisher().edits.tracks.list({ packageName, editId }), highestVersionCode(packageName, editId)]);
        return { tracks: data.tracks ?? [], highestVersionCode: highest ?? null };
      }),
  );

  defineTool(
    server,
    "play_get_release_status",
    {
      title: "Release review status",
      description:
        "Review/publishing state of releases per track: draft, not sent for review, in review, approved but not published, rejected, or published. " +
        "Use it to answer 'is my update live / approved / rejected?'.",
      inputSchema: { packageName, track: trackName.optional().describe("Defaults to every track") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ packageName, track }) => {
      const ap = publisher();
      const tracks = track
        ? [track]
        : await readEdit(packageName, async (editId) => ((await ap.edits.tracks.list({ packageName, editId })).data.tracks ?? []).map((t) => t.track!).filter(Boolean));
      const releases = [];
      for (const t of tracks) {
        const { data } = await ap.applications.tracks.releases.list({ parent: `applications/${packageName}/tracks/${t}` });
        for (const r of data.releases ?? []) {
          const state = r.releaseLifecycleState ?? "RELEASE_LIFECYCLE_STATE_UNSPECIFIED";
          releases.push({
            track: r.track ?? t,
            releaseName: r.releaseName,
            versionCodes: (r.activeArtifacts ?? []).map((x) => x.versionCode),
            state: state.replace("RELEASE_LIFECYCLE_STATE_", ""),
            meaning: LIFECYCLE[state] ?? "unknown",
          });
        }
      }
      return { releases };
    },
  );

  defineTool(
    server,
    "play_upload_release",
    {
      title: "Upload AAB/APK (and optionally release it)",
      description:
        "Uploads a signed .aab (preferred) or .apk, optionally with its ProGuard/R8 mapping and native debug symbols, and assigns it to a track " +
        "in the same commit (always pass track; internal is the safe default). Runs the compliance preflight first, against Google's current " +
        "requirements verified live, and refuses on blockers (target API, billing library, debug signing...). versionCode must be higher than " +
        "every previous upload. For production, status must be explicit.",
      inputSchema: {
        packageName,
        filePath: z.string().describe("Absolute path to the signed .aab or .apk"),
        mappingFilePath: z.string().optional().describe("R8/ProGuard mapping.txt for deobfuscation"),
        nativeDebugSymbolsPath: z.string().optional().describe("Zip of native debug symbols"),
        track: trackName.optional().describe("If set, also creates a release on this track"),
        status: releaseStatus.optional().describe("Release status when track is set. Defaults to completed for non-production tracks."),
        userFraction,
        releaseName: z.string().optional(),
        releaseNotes,
        inAppUpdatePriority,
        ackBundleInstallationWarning: z.boolean().optional().describe("Acknowledge Google's large-download-size warning for big bundles"),
        skipPreflight: z.boolean().optional().describe("Upload even if the preflight finds blockers. Only when the user explicitly accepts."),
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      requireStatusForProduction(a.track, a.status);
      const file = assertUploadFile(a.filePath);
      const isApk = file.toLowerCase().endsWith(".apk");
      if (!isApk && !file.toLowerCase().endsWith(".aab")) throw new Error("filePath must be a .aab or .apk");
      const preflightSummary = await gateUpload(file, a.packageName, a.skipPreflight);
      const mapping = a.mappingFilePath ? assertUploadFile(a.mappingFilePath) : undefined;
      const symbols = a.nativeDebugSymbolsPath ? assertUploadFile(a.nativeDebugSymbolsPath) : undefined;
      const ap = publisher();

      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          let versionCode: number;
          let sha256: string | undefined;
          if (isApk) {
            const { data } = await ap.edits.apks.upload({
              packageName: a.packageName,
              editId,
              media: { mimeType: "application/vnd.android.package-archive", body: fs.createReadStream(file) },
            });
            versionCode = data.versionCode!;
            sha256 = data.binary?.sha256 ?? undefined;
          } else {
            const { data } = await ap.edits.bundles.upload({
              packageName: a.packageName,
              editId,
              ackBundleInstallationWarning: a.ackBundleInstallationWarning,
              media: { mimeType: "application/octet-stream", body: fs.createReadStream(file) },
            });
            versionCode = data.versionCode!;
            sha256 = data.sha256 ?? undefined;
          }
          if (mapping) {
            await ap.edits.deobfuscationfiles.upload({
              packageName: a.packageName,
              editId,
              apkVersionCode: versionCode,
              deobfuscationFileType: "proguard",
              media: { mimeType: "application/octet-stream", body: fs.createReadStream(mapping) },
            });
          }
          if (symbols) {
            await ap.edits.deobfuscationfiles.upload({
              packageName: a.packageName,
              editId,
              apkVersionCode: versionCode,
              deobfuscationFileType: "nativeCode",
              media: { mimeType: "application/octet-stream", body: fs.createReadStream(symbols) },
            });
          }
          let trackResult: unknown;
          if (a.track) {
            const release = buildRelease({
              versionCodes: [versionCode],
              status: a.status ?? "completed",
              userFraction: a.userFraction,
              name: a.releaseName,
              releaseNotes: a.releaseNotes,
              inAppUpdatePriority: a.inAppUpdatePriority,
            });
            const existing = await getTrackReleases(a.packageName, editId, a.track);
            trackResult = await putTrack(a.packageName, editId, a.track, mergeReleases(existing, release));
          }
          return { versionCode, sha256, mappingUploaded: !!mapping, nativeSymbolsUploaded: !!symbols, track: trackResult };
        },
        a,
      );
      return { committed, ...result, preflight: preflightSummary };
    },
  );

  defineTool(
    server,
    "play_set_track_release",
    {
      title: "Create/replace a release on a track",
      description:
        "Puts already-uploaded version codes on a track. completed replaces the track's releases; inProgress/halted keeps the current completed " +
        "release serving everyone else; draft keeps live releases.",
      inputSchema: {
        packageName,
        track: trackName,
        versionCodes: z.array(z.union([z.number().int(), z.string()])).min(1),
        status: releaseStatus,
        userFraction,
        releaseName: z.string().optional(),
        releaseNotes,
        inAppUpdatePriority,
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      const release = buildRelease({
        versionCodes: a.versionCodes,
        status: a.status,
        userFraction: a.userFraction,
        name: a.releaseName,
        releaseNotes: a.releaseNotes,
        inAppUpdatePriority: a.inAppUpdatePriority,
      });
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => putTrack(a.packageName, editId, a.track, mergeReleases(await getTrackReleases(a.packageName, editId, a.track), release)),
        a,
      );
      return { committed, track: result };
    },
  );

  defineTool(
    server,
    "play_promote_release",
    {
      title: "Promote a release between tracks",
      description:
        "Copies a release from one track to another (e.g. internal -> production). Defaults to the source track's newest live release and copies its " +
        "name and release notes unless overridden. For production, status must be explicit.",
      inputSchema: {
        packageName,
        fromTrack: trackName,
        toTrack: trackName,
        versionCodes: z.array(z.union([z.number().int(), z.string()])).optional().describe("Defaults to the source track's current release"),
        status: releaseStatus.optional().describe("Defaults to completed for non-production tracks"),
        userFraction,
        releaseName: z.string().optional(),
        releaseNotes,
        inAppUpdatePriority,
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      requireStatusForProduction(a.toTrack, a.status);
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          const source = await getTrackReleases(a.packageName, editId, a.fromTrack);
          let picked: TrackRelease | undefined;
          if (a.versionCodes?.length) {
            const want = a.versionCodes.map(String);
            picked = source.find((r) => want.every((c) => r.versionCodes?.includes(c)));
            if (!picked) picked = { versionCodes: want };
          } else {
            const order = ["inProgress", "completed", "halted", "draft"];
            picked = [...source].sort((x, y) => order.indexOf(x.status ?? "") - order.indexOf(y.status ?? ""))[0];
            if (!picked) throw new Error(`Track "${a.fromTrack}" has no releases to promote.`);
          }
          const release = buildRelease({
            versionCodes: picked.versionCodes ?? [],
            status: a.status ?? "completed",
            userFraction: a.userFraction,
            name: a.releaseName ?? picked.name ?? undefined,
            releaseNotes: a.releaseNotes ?? (picked.releaseNotes as { language: string; text: string }[] | undefined),
            inAppUpdatePriority: a.inAppUpdatePriority ?? picked.inAppUpdatePriority ?? undefined,
          });
          const existing = await getTrackReleases(a.packageName, editId, a.toTrack);
          return putTrack(a.packageName, editId, a.toTrack, mergeReleases(existing, release));
        },
        a,
      );
      return { committed, track: result };
    },
  );

  defineTool(
    server,
    "play_update_rollout",
    {
      title: "Change a staged rollout",
      description:
        "Adjusts the staged (inProgress/halted) release on a track: set_fraction (increase %), halt, resume, or complete (100%). Other releases are kept.",
      inputSchema: {
        packageName,
        track: trackName.default("production"),
        action: z.enum(["set_fraction", "halt", "resume", "complete"]),
        userFraction: userFraction.describe("Required for set_fraction"),
        ...writeOptions,
      },
      annotations: { destructiveHint: true, openWorldHint: true },
    },
    async (a) => {
      const { result, committed } = await withEdit(
        a.packageName,
        async (editId) => {
          const releases = await getTrackReleases(a.packageName, editId, a.track);
          const staged = releases.find((r) => r.status === "inProgress" || r.status === "halted");
          if (!staged) throw new Error(`No staged (inProgress/halted) release on track "${a.track}".`);
          const rest = releases.filter((r) => r !== staged);
          let next: TrackRelease[];
          switch (a.action) {
            case "set_fraction":
              if (a.userFraction === undefined) throw new Error("set_fraction requires userFraction.");
              next = [...rest, { ...staged, status: "inProgress", userFraction: a.userFraction }];
              break;
            case "halt":
              next = [...rest, { ...staged, status: "halted" }];
              break;
            case "resume":
              next = [...rest, { ...staged, status: "inProgress" }];
              break;
            case "complete": {
              const { userFraction: _drop, ...done } = staged;
              next = [{ ...done, status: "completed" }];
              break;
            }
          }
          return putTrack(a.packageName, editId, a.track, next);
        },
        a,
      );
      return { committed, track: result };
    },
  );

  defineTool(
    server,
    "play_internal_share_upload",
    {
      title: "Internal app sharing upload",
      description:
        "Uploads an .aab/.apk to Internal App Sharing and returns a download link for testers (no review, no track, no versionCode rules).",
      inputSchema: { packageName, filePath: z.string().describe("Absolute path to .aab or .apk") },
      annotations: { openWorldHint: true },
    },
    async ({ packageName, filePath }) => {
      const file = assertUploadFile(filePath);
      const ap = publisher();
      const media = { mimeType: "application/octet-stream", body: fs.createReadStream(file) };
      const { data } = file.toLowerCase().endsWith(".apk")
        ? await ap.internalappsharingartifacts.uploadapk({ packageName, media })
        : await ap.internalappsharingartifacts.uploadbundle({ packageName, media });
      return data;
    },
  );
}
