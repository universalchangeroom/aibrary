"use server";

import { revalidatePath } from "next/cache";

import { createServiceClient } from "@/lib/supabase/admin";
import type { VoteTargetType, VoteValue } from "@/lib/types";

export interface CastVoteInput {
  targetType: VoteTargetType;
  targetId: string;
  value: VoteValue;
  /** Path to revalidate after the vote changes (e.g. `/feed` or `/feed/[id]`). */
  path: string;
}

export interface CastVoteResult {
  success: boolean;
  error?: string;
  /** The caller's vote after the action (`null` if cleared). */
  userVote: VoteValue | null;
}

/**
 * Zero-auth open mode: records a vote with user_id null (no account required).
 */
export async function castVote(input: CastVoteInput): Promise<CastVoteResult> {
  if (input.value !== 1 && input.value !== -1) {
    return { success: false, error: "Invalid vote value.", userVote: null };
  }

  if (input.targetType !== "thread" && input.targetType !== "footnote") {
    return { success: false, error: "Invalid vote target.", userVote: null };
  }

  try {
    const supabase = createServiceClient();
    const { error } = await supabase.from("votes").insert({
      user_id: null,
      target_type: input.targetType,
      target_id: input.targetId,
      value: input.value,
    });

    if (error) {
      return { success: false, error: error.message, userVote: null };
    }
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to cast vote.",
      userVote: null,
    };
  }

  revalidatePath(input.path);
  if (input.path !== "/feed") {
    revalidatePath("/feed");
  }

  return { success: true, userVote: input.value };
}
