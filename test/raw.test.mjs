// play_api_request URL building: Google's paths must work, and the token must never leave Google's API base.
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildApiUrl } from "../dist/tools/raw.js";

test("top-level custom methods resolve on the API base", () => {
  assert.equal(buildApiUrl("playdeveloperreporting", "apps:search").toString(), "https://playdeveloperreporting.googleapis.com/v1beta1/apps:search");
});

test("nested paths and custom methods still resolve", () => {
  assert.equal(
    buildApiUrl("androidpublisher", "applications/com.example.app/edits/123:commit").toString(),
    "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/com.example.app/edits/123:commit",
  );
});

test("absolute URLs, leading slashes and dot segments are refused", () => {
  for (const p of ["https://evil.example/x", "//evil.example/x", "/v1beta1/apps", "\\evil", "../x", "apps/../../x", ""]) {
    assert.throws(() => buildApiUrl("playdeveloperreporting", p), undefined, p);
  }
});

test("encoded dot segments cannot escape the base path", () => {
  assert.throws(() => buildApiUrl("androidpublisher", "%2e%2e/%2e%2e/x"), /left the allowed Google API base/);
});

test("scheme-like paths without // stay on the API host", () => {
  const url = buildApiUrl("androidpublisher", "https:evil.example");
  assert.equal(url.origin, "https://androidpublisher.googleapis.com");
});
