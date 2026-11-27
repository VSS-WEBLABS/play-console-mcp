import { androidpublisher, type androidpublisher_v3 } from "@googleapis/androidpublisher";
import { playdeveloperreporting, type playdeveloperreporting_v1beta1 } from "@googleapis/playdeveloperreporting";
import type { JWT } from "google-auth-library";
import { getAuth } from "./auth.js";

let publisherClient: { auth: JWT; client: androidpublisher_v3.Androidpublisher } | null = null;
let reportingClient: { auth: JWT; client: playdeveloperreporting_v1beta1.Playdeveloperreporting } | null = null;

export function publisher(): androidpublisher_v3.Androidpublisher {
  const auth = getAuth();
  if (publisherClient?.auth !== auth) {
    publisherClient = { auth, client: androidpublisher({ version: "v3", auth }) };
  }
  return publisherClient.client;
}

export function reporting(): playdeveloperreporting_v1beta1.Playdeveloperreporting {
  const auth = getAuth();
  if (reportingClient?.auth !== auth) {
    reportingClient = { auth, client: playdeveloperreporting({ version: "v1beta1", auth }) };
  }
  return reportingClient.client;
}

export type { androidpublisher_v3, playdeveloperreporting_v1beta1 };
