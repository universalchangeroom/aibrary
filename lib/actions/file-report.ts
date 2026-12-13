"use server";

import { createServiceClient } from "@/lib/supabase/admin";

export type FileReportResult =
  | { success: true }
  | { success: false; error: string };

/** Zero-auth open mode: file a report with reporter_id null. */
export async function fileThreadReport(input: {
  threadId: string;
  reason: string;
}): Promise<FileReportResult> {
  const threadId = input.threadId.trim();
  const reason = input.reason.trim();

  if (!threadId) return { success: false, error: "Thread id is required." };
  if (!reason) return { success: false, error: "A report reason is required." };

  try {
    const admin = createServiceClient();
    const { error } = await admin.from("reports").insert({
      thread_id: threadId,
      reporter_id: null,
      reason,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Could not submit your report.",
    };
  }
}
