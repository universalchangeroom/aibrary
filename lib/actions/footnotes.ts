"use server";

import { revalidatePath } from "next/cache";

import { createServiceClient } from "@/lib/supabase/admin";

export type AddFootnoteResult =
  | { success: true }
  | { success: false; error: string };

/** Zero-auth open mode: insert a footnote with author_id null. */
export async function addFootnote(input: {
  threadId: string;
  quotedText: string;
  body: string;
  sourceUrl?: string | null;
}): Promise<AddFootnoteResult> {
  const threadId = input.threadId.trim();
  const quotedText = input.quotedText.trim();
  const body = input.body.trim();
  const sourceUrl = input.sourceUrl?.trim() || null;

  if (!threadId) return { success: false, error: "Thread id is required." };
  if (!quotedText) return { success: false, error: "Quoted text is required." };
  if (!body) return { success: false, error: "Please add a correction or context note." };

  try {
    const admin = createServiceClient();
    const { error } = await admin.from("footnotes").insert({
      thread_id: threadId,
      author_id: null,
      quoted_text: quotedText,
      body,
      source_url: sourceUrl,
    });

    if (error) {
      return { success: false, error: error.message };
    }

    revalidatePath(`/feed/${threadId}`);
    revalidatePath("/feed");
    return { success: true };
  } catch (err) {
    return {
      success: false,
      error: err instanceof Error ? err.message : "Failed to submit footnote.",
    };
  }
}
