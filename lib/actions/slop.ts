"use server";

import { revalidatePath } from "next/cache";

import { createServiceClient } from "@/lib/supabase/admin";

export type MarkSlopResult =
  | { success: true; slopCount: number; alreadyMarked?: boolean }
  | { success: false; error: string };

/**
 * Zero-auth open mode: mark a thread with Mr. Slop (user_id null).
 */
export async function markSlop(threadId: string): Promise<MarkSlopResult> {
  const id = threadId.trim();
  if (!id) {
    return { success: false, error: "Thread id is required." };
  }

  try {
    const admin = createServiceClient();
    const { data: thread, error: threadError } = await admin
      .from("threads")
      .select("id, slop_count")
      .eq("id", id)
      .maybeSingle();

    if (threadError || !thread) {
      return {
        success: false,
        error: threadError?.message || "Thread not found.",
      };
    }

    const currentSlop =
      typeof thread.slop_count === "number" ? Math.max(0, thread.slop_count) : 0;

    const { error: markError } = await admin.from("slop_marks").insert({
      user_id: null,
      thread_id: id,
    });

    if (markError && markError.code !== "23505") {
      return { success: false, error: markError.message };
    }

    const nextSlop = currentSlop + 1;
    const { data: updated, error: updateError } = await admin
      .from("threads")
      .update({ slop_count: nextSlop })
      .eq("id", id)
      .select("slop_count")
      .maybeSingle();

    if (updateError || !updated) {
      return {
        success: false,
        error: updateError?.message || "Failed to update slop count.",
      };
    }

    const slopCount =
      typeof updated.slop_count === "number" ? updated.slop_count : nextSlop;

    revalidatePath("/feed");
    revalidatePath(`/feed/${id}`);

    return { success: true, slopCount };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to mark slop.",
    };
  }
}
