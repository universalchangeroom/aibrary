"use server";

import { revalidatePath } from "next/cache";

import {
  WEEKDAY_CAP,
  asTokenBalance,
  ensureViewerPropsBalance,
  getLocalDayInfo,
  normalizeTimezone,
  type EnsuredProfile,
} from "@/lib/props-balance";
import {
  MAX_PROPS_ENDORSEMENT_COMMENT_LENGTH,
  PROPS_INFLUENCE_CAP,
} from "@/lib/props-cap";
import { createClient } from "@/lib/supabase/server";

type ActionResult =
  | { success: true; message?: string; profile?: EnsuredProfile }
  | { success: false; error: string };

type GivePropsResult =
  | {
      success: true;
      message?: string;
      remainingBalance: number;
      totalTokens: number;
      /** Viewer's cumulative Props on this thread after the gift. */
      viewerGivenTotal: number;
      /** True when this gift brought the viewer to the Influence Cap. */
      reachedMaxProps: boolean;
    }
  | { success: false; error: string };

type RetractPropsResult =
  | {
      success: true;
      burnedAmount: number;
      totalTokens: number;
    }
  | { success: false; error: string };

type CuratorNoteResult =
  | {
      success: true;
      comment: string | null;
    }
  | { success: false; error: string };

type GetCuratorNoteResult =
  | {
      success: true;
      comment: string | null;
      hasEndorsement: boolean;
    }
  | { success: false; error: string };

type ToggleStarResult =
  | { success: true; starred: boolean }
  | { success: false; error: string };

/**
 * Cookie-bound Props wallet for the signed-in viewer.
 * Used by the client header so Discover can stay ISR-friendly.
 */
export async function getViewerPropsBalance(): Promise<number | null> {
  // Zero-auth open mode: no wallet — UI can show a generous open balance.
  return 999;
}

type SupabaseServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Ensures a Max Props endorsement row exists for (thread, user).
 * Comment stays null until the curator publishes a note.
 */
async function ensureMaxPropsEndorsement(
  supabase: SupabaseServerClient,
  threadId: string,
  userId: string
): Promise<{ ok: boolean; error?: string }> {
  const { data: existing, error: selectError } = await supabase
    .from("max_props_endorsements")
    .select("id")
    .eq("thread_id", threadId)
    .eq("user_id", userId)
    .maybeSingle();

  if (selectError) {
    return { ok: false, error: selectError.message };
  }

  if (existing) {
    return { ok: true };
  }

  const { error: insertError } = await supabase
    .from("max_props_endorsements")
    .insert({
      thread_id: threadId,
      user_id: userId,
      comment: null,
    });

  if (insertError) {
    // Concurrent unlock race: unique (thread_id, user_id) already satisfied.
    if (insertError.code === "23505") {
      return { ok: true };
    }
    return { ok: false, error: insertError.message };
  }

  return { ok: true };
}

async function deleteMaxPropsEndorsement(
  supabase: SupabaseServerClient,
  threadId: string,
  userId: string
): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase
    .from("max_props_endorsements")
    .delete()
    .eq("thread_id", threadId)
    .eq("user_id", userId);

  if (error) {
    return { ok: false, error: error.message };
  }

  return { ok: true };
}

/**
 * Applies weekly decay/reset rules to a user's Props balance.
 * If the auth trigger never created a profiles row, upserts one with Honest Start.
 */
export async function evaluatePropsDecay(userId: string): Promise<ActionResult> {
  if (!userId) {
    return { success: false, error: "Missing user id." };
  }

  const supabase = await createClient();

  // Fallback when Supabase auth → profiles trigger fails silently.
  const ensured = await ensureViewerPropsBalance(supabase, userId);
  if (!ensured.profile || ensured.balance == null) {
    return {
      success: false,
      error:
        ("error" in ensured && ensured.error) ||
        "Unable to load or create profile.",
    };
  }

  let profile = ensured.profile;

  const timeZone = normalizeTimezone(profile.timezone);
  const now = new Date();
  const nowInfo = getLocalDayInfo(now, timeZone);
  const lastResetDate = profile.last_token_reset
    ? new Date(profile.last_token_reset)
    : null;
  const lastResetInfo = lastResetDate
    ? getLocalDayInfo(lastResetDate, timeZone)
    : null;

  const currentBalance = asTokenBalance(profile.token_balance) ?? 0;
  const todayCap = WEEKDAY_CAP[nowInfo.dayKey];

  let nextBalance = currentBalance;
  let shouldUpdate = false;

  // Sunday weekly top-up once per local Sunday (only grant day; never raise
  // mid-week balances up to the weekday cap on page load).
  if (nowInfo.dayKey === "Sun") {
    if (lastResetInfo?.dateKey !== nowInfo.dateKey) {
      nextBalance = 100;
      shouldUpdate = true;
    }
  } else if (currentBalance > todayCap) {
    // Cap DOWN only when over today's max (e.g. Mon 100 → Tue 80).
    // Never top up a spent balance to the weekday cap.
    nextBalance = todayCap;
    shouldUpdate = true;
  }

  if (!shouldUpdate) {
    return { success: true, profile };
  }

  const nowIso = new Date().toISOString();
  // Service role: user-scoped UPDATE can silently affect 0 rows under RLS.
  let updated: {
    id: string;
    token_balance: number | null;
    timezone: string | null;
    last_token_reset: string | null;
    auto_unstar: boolean | null;
  } | null = null;
  let updateError: { message: string } | null = null;

  try {
    const { createServiceClient } = await import("@/lib/supabase/admin");
    const admin = createServiceClient();
    const result = await admin
      .from("profiles")
      .update({
        token_balance: nextBalance,
        last_token_reset: nowIso,
      })
      .eq("id", userId)
      .select("id, token_balance, timezone, last_token_reset, auto_unstar")
      .maybeSingle();
    updated = result.data;
    updateError = result.error;
  } catch (err) {
    updateError = {
      message:
        err instanceof Error
          ? err.message
          : "Service role is required to apply Props decay.",
    };
  }

  if (updateError) {
    return { success: false, error: updateError.message };
  }

  if (!updated) {
    return {
      success: false,
      error: "Failed to update Props balance (no profile row updated).",
    };
  }

  profile = {
    id: userId,
    token_balance: asTokenBalance(updated.token_balance) ?? nextBalance,
    timezone: (updated?.timezone as string | null) ?? profile.timezone,
    last_token_reset:
      (updated?.last_token_reset as string | null) ?? nowIso,
    auto_unstar: (updated?.auto_unstar as boolean | null) ?? profile.auto_unstar,
  };

  return { success: true, profile };
}

/**
 * Spends Props from the current user on a thread.
 */
export async function giveProps(
  threadId: string,
  amount: number
): Promise<GivePropsResult> {
  if (!threadId) {
    return { success: false, error: "Missing thread id." };
  }

  if (!Number.isInteger(amount) || amount <= 0) {
    return { success: false, error: "Props amount must be a positive integer." };
  }

  // Zero-auth open mode: no wallet / login — credit the thread directly.
  let admin: ReturnType<
    typeof import("@/lib/supabase/admin").createServiceClient
  >;
  try {
    const { createServiceClient } = await import("@/lib/supabase/admin");
    admin = createServiceClient();
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Service role is required to give Props.",
    };
  }

  const { data: thread, error: threadError } = await admin
    .from("threads")
    .select("id, author_id, total_tokens")
    .eq("id", threadId)
    .single();

  if (threadError || !thread) {
    return { success: false, error: threadError?.message || "Thread not found." };
  }

  const previouslyGiven = 0;
  const remainingBalance = 999;
  const threadTotal =
    typeof thread.total_tokens === "number" ? thread.total_tokens : 0;
  const nextTotal = threadTotal + amount;

  const { data: updatedThread, error: addError } = await admin
    .from("threads")
    .update({ total_tokens: nextTotal, props_count: nextTotal })
    .eq("id", threadId)
    .select("id, total_tokens, props_count")
    .maybeSingle();

  if (addError || !updatedThread) {
    return {
      success: false,
      error: addError?.message || "Failed to update thread Props total.",
    };
  }

  await admin.from("token_transactions").insert({
    giver_id: null,
    thread_id: threadId,
    amount,
  });

  const viewerGivenTotal = previouslyGiven + amount;
  const reachedMaxProps = viewerGivenTotal >= PROPS_INFLUENCE_CAP;

  if (reachedMaxProps) {
    await admin.from("max_props_endorsements").insert({
      thread_id: threadId,
      user_id: null,
      comment: null,
    });
  }

  revalidatePath("/", "layout");
  revalidatePath("/");
  revalidatePath("/feed");
  revalidatePath(`/feed/${threadId}`);
  if (thread.author_id) {
    revalidatePath(`/user/${thread.author_id}`);
  }

  return {
    success: true,
    remainingBalance,
    totalTokens: nextTotal,
    viewerGivenTotal,
    reachedMaxProps,
  };
}

/**
 * Retracts (burns) all Props the current user previously gave to a thread.
 * Ledger rows are deleted and the thread total is decremented, but the giver's
 * wallet balance is NOT refunded — burned Props are gone permanently.
 */
export async function retractProps(
  _threadId: string
): Promise<RetractPropsResult> {
  return {
    success: false,
    error: "Props retraction is unavailable in open mode.",
  };
}

/**
 * Loads the current user's Max Props curator note for a thread (if any).
 */
export async function getMyMaxPropsEndorsement(
  _threadId: string
): Promise<GetCuratorNoteResult> {
  return { success: true, comment: null, hasEndorsement: false };
}

/**
 * Publishes or updates the optional curator note for a Max Props endorsement.
 * Zero-auth: attaches the note to the newest null-user endorsement for the thread.
 */
export async function publishMaxPropsCuratorNote(
  threadId: string,
  comment: string
): Promise<CuratorNoteResult> {
  const trimmed = comment.trim();
  if (!threadId) {
    return { success: false, error: "Missing thread id." };
  }
  if (trimmed.length > MAX_PROPS_ENDORSEMENT_COMMENT_LENGTH) {
    return {
      success: false,
      error: `Curator note must be at most ${MAX_PROPS_ENDORSEMENT_COMMENT_LENGTH} characters.`,
    };
  }

  try {
    const { createServiceClient } = await import("@/lib/supabase/admin");
    const admin = createServiceClient();
    const note = trimmed.length > 0 ? trimmed : null;

    const { data: existing } = await admin
      .from("max_props_endorsements")
      .select("id")
      .eq("thread_id", threadId)
      .is("user_id", null)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (existing?.id) {
      const { error } = await admin
        .from("max_props_endorsements")
        .update({ comment: note, updated_at: new Date().toISOString() })
        .eq("id", existing.id);
      if (error) return { success: false, error: error.message };
    } else {
      const { error } = await admin.from("max_props_endorsements").insert({
        thread_id: threadId,
        user_id: null,
        comment: note,
      });
      if (error) return { success: false, error: error.message };
    }

    revalidatePath("/feed");
    revalidatePath(`/feed/${threadId}`);
    return { success: true, comment: note };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to save curator note.",
    };
  }
}

/**
 * Toggles whether the current user has starred a thread.
 */
export async function toggleStar(_threadId: string): Promise<ToggleStarResult> {
  return {
    success: false,
    error: "Starring is unavailable in open mode.",
  };
}

