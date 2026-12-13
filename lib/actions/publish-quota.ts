"use server";

import {
  buildPublishQuotaSnapshot,
  type PublishQuotaSnapshot,
} from "@/lib/publish-quota";

/**
 * Zero-auth open mode: no per-user quota.
 */
export async function getViewerPublishQuota(): Promise<PublishQuotaSnapshot | null> {
  return buildPublishQuotaSnapshot({ isAdmin: true, used: 0 });
}
