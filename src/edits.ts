import { publisher } from "./clients.js";

export interface WriteOptions {
  validateOnly?: boolean;
  changesNotSentForReview?: boolean;
}

const editQueues = new Map<string, Promise<unknown>>();

/**
 * Google keeps one open edit per app, and opening another deletes the first ("This Edit has been deleted").
 * Parallel tool calls for the same app therefore run one at a time. Edits must not nest for the same app.
 */
function oneEditAtATime<T>(packageName: string, fn: () => Promise<T>): Promise<T> {
  const run = (editQueues.get(packageName) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => undefined);
  editQueues.set(packageName, tail);
  void tail.then(() => {
    if (editQueues.get(packageName) === tail) editQueues.delete(packageName);
  });
  return run;
}

/**
 * Runs `fn` inside a fresh Play edit, then commits it (or validates and discards it when
 * validateOnly is set). The edit is deleted if anything fails, so no half-applied edits linger.
 */
export function withEdit<T>(
  packageName: string,
  fn: (editId: string) => Promise<T>,
  opts: WriteOptions = {},
): Promise<{ result: T; committed: boolean; editId: string }> {
  return oneEditAtATime(packageName, () => runEdit(packageName, fn, opts));
}

async function runEdit<T>(
  packageName: string,
  fn: (editId: string) => Promise<T>,
  opts: WriteOptions,
): Promise<{ result: T; committed: boolean; editId: string }> {
  const ap = publisher();
  const { data } = await ap.edits.insert({ packageName, requestBody: {} });
  const editId = data.id!;
  try {
    const result = await fn(editId);
    if (opts.validateOnly) {
      await ap.edits.validate({ packageName, editId });
      await ap.edits.delete({ packageName, editId }).catch(() => {});
      return { result, committed: false, editId };
    }
    await ap.edits.commit({
      packageName,
      editId,
      ...(opts.changesNotSentForReview ? { changesNotSentForReview: true } : {}),
    });
    return { result, committed: true, editId };
  } catch (e) {
    await ap.edits.delete({ packageName, editId }).catch(() => {});
    throw e;
  }
}

/** Highest versionCode Play has seen for the app (uploaded bundles/APKs and track releases). */
export async function highestVersionCode(packageName: string, editId: string): Promise<number | undefined> {
  const ap = publisher();
  const [bundles, apks, tracks] = await Promise.all([
    ap.edits.bundles.list({ packageName, editId }),
    ap.edits.apks.list({ packageName, editId }),
    ap.edits.tracks.list({ packageName, editId }),
  ]);
  const codes = [
    ...(bundles.data.bundles ?? []).map((b) => b.versionCode ?? 0),
    ...(apks.data.apks ?? []).map((a) => a.versionCode ?? 0),
    ...(tracks.data.tracks ?? []).flatMap((t) => (t.releases ?? []).flatMap((r) => (r.versionCodes ?? []).map(Number))),
  ].filter((n) => Number.isFinite(n) && n > 0);
  return codes.length ? Math.max(...codes) : undefined;
}

/** Read-only access to edit-scoped resources (tracks, listings, images...). The edit is always discarded. */
export function readEdit<T>(packageName: string, fn: (editId: string) => Promise<T>): Promise<T> {
  return oneEditAtATime(packageName, async () => {
    const ap = publisher();
    const { data } = await ap.edits.insert({ packageName, requestBody: {} });
    const editId = data.id!;
    try {
      return await fn(editId);
    } finally {
      await ap.edits.delete({ packageName, editId }).catch(() => {});
    }
  });
}
