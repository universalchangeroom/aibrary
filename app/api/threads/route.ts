import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";

import {
  asHttpUrl,
  detectArtifactType,
  isArtifactType,
  type ArtifactType,
} from "@/lib/artifact";
import { createServiceClient } from "@/lib/supabase/admin";
import { normalizeSourceModelForStorage } from "@/lib/share-source-model";
import { asChatMessages } from "@/lib/types";
import { parseRawText } from "@/lib/parse-raw-text";
import {
  IMAGE_REVIEW_MESSAGE,
  resolveThreadStatusForContent,
} from "@/lib/thread-status";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface MessageBody {
  role?: unknown;
  content?: unknown;
}

interface PublishThreadBody {
  title?: unknown;
  content?: unknown;
  messages?: unknown;
  transcript?: unknown;
  source_model?: unknown;
  source?: unknown;
  source_url?: unknown;
  /** @deprecated Prefer `source_url`. */
  originalUrl?: unknown;
  artifact_url?: unknown;
  artifact_type?: unknown;
  summary?: unknown;
  tags?: unknown;
  is_public?: unknown;
}

function isMessageArray(value: unknown): value is { role: "user" | "assistant" | "system"; content: string }[] {
  if (!Array.isArray(value) || value.length === 0) return false;

  return value.every((item) => {
    if (!item || typeof item !== "object") return false;
    const msg = item as MessageBody;
    return (
      (msg.role === "user" || msg.role === "assistant" || msg.role === "system") &&
      typeof msg.content === "string" &&
      msg.content.trim().length > 0
    );
  });
}

function sourceModelFromPayload(body: PublishThreadBody): string | null {
  if (typeof body.source_model === "string" && body.source_model.trim()) {
    const rawModel = body.source_model.trim().slice(0, 120);
    const normalized = normalizeSourceModelForStorage(rawModel);
    // Values outside the known platform families are intentional "Other"
    // entries and should retain the model name supplied by the author.
    return normalized === "other" && rawModel.toLowerCase() !== "other"
      ? rawModel
      : normalized;
  }

  if (typeof body.source === "string") {
    return normalizeSourceModelForStorage(body.source);
  }

  return null;
}

/**
 * POST /api/threads (zero-auth / open mode)
 * Body: { title, content, source_model?, source_url?, artifact_url?, artifact_type?, summary?, tags?, is_public? }
 * Inserts a public.threads row with author_id = null.
 */
export async function POST(request: Request) {
  let body: PublishThreadBody;
  try {
    body = (await request.json()) as PublishThreadBody;
  } catch {
    return NextResponse.json(
      { success: false, error: "Request body must be valid JSON." },
      { status: 400 }
    );
  }

  const title =
    typeof body.title === "string" && body.title.trim()
      ? body.title.trim()
      : "";
  // Canonical column is `content` (jsonb [{role, content}]). Also accept
  // `messages` / a Markdown `transcript` string so editor payloads are not dropped.
  let content: unknown = body.content ?? body.messages;
  if (!isMessageArray(content)) {
    const coerced = asChatMessages(content);
    if (coerced.length > 0) content = coerced;
  }
  if (!isMessageArray(content) && typeof body.transcript === "string") {
    const parsed = parseRawText(body.transcript);
    if (parsed.messages.length > 0) content = parsed.messages;
  }
  const tags = Array.isArray(body.tags)
    ? body.tags.filter((tag): tag is string => typeof tag === "string" && tag.trim().length > 0)
    : [];
  const summary =
    typeof body.summary === "string" && body.summary.trim()
      ? body.summary.trim().slice(0, 2_000)
      : null;
  const rawSourceUrl =
    (typeof body.source_url === "string" && body.source_url.trim()
      ? body.source_url.trim()
      : null) ??
    (typeof body.originalUrl === "string" && body.originalUrl.trim()
      ? body.originalUrl.trim()
      : null);
  const sourceUrl = rawSourceUrl ? rawSourceUrl.slice(0, 2_000) : null;
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return NextResponse.json(
          {
            success: false,
            error: "Original chat link must be an http(s) URL.",
          },
          { status: 400 }
        );
      }
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Original chat link must be a valid URL.",
        },
        { status: 400 }
      );
    }
  }

  const rawArtifactUrl =
    typeof body.artifact_url === "string" && body.artifact_url.trim()
      ? body.artifact_url.trim().slice(0, 2_000)
      : null;
  let artifactUrl: string | null = null;
  let artifactType: ArtifactType | null = null;
  if (rawArtifactUrl) {
    artifactUrl = asHttpUrl(rawArtifactUrl);
    if (!artifactUrl) {
      return NextResponse.json(
        {
          success: false,
          error: "Artifact URL must be a valid http(s) URL.",
        },
        { status: 400 }
      );
    }
    if (isArtifactType(body.artifact_type)) {
      artifactType = body.artifact_type;
    } else {
      artifactType = detectArtifactType(artifactUrl);
    }
  }

  const isPublic = body.is_public !== false;
  const sourceModel = sourceModelFromPayload(body);

  if (!title) {
    return NextResponse.json(
      { success: false, error: "A thread title is required." },
      { status: 400 }
    );
  }

  const messagesToInsert = asChatMessages(content);
  if (messagesToInsert.length === 0) {
    return NextResponse.json(
      {
        success: false,
        error:
          "Thread content must be a non-empty array of { role, content } messages.",
      },
      { status: 400 }
    );
  }

  // Image Markdown in any turn → hold for admin review off the public feed.
  const status = resolveThreadStatusForContent(messagesToInsert);
  const pendingReview = status === "pending_review";

  let supabase;
  try {
    supabase = createServiceClient();
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: "Supabase is not configured on the server.",
      },
      { status: 500 }
    );
  }

  const { data: thread, error: insertError } = await supabase
    .from("threads")
    .insert({
      author_id: null,
      title,
      content: messagesToInsert,
      source_model: sourceModel,
      source_url: sourceUrl,
      artifact_url: artifactUrl,
      artifact_type: artifactType,
      summary,
      tags,
      is_public: isPublic,
      status,
    })
    .select("id, title, created_at, status")
    .single();

  if (insertError || !thread) {
    return NextResponse.json(
      {
        success: false,
        error: insertError?.message || "Failed to save thread.",
      },
      { status: 422 }
    );
  }

  if (!pendingReview) {
    revalidatePath("/feed");
  }
  revalidatePath(`/feed/${thread.id}`);

  return NextResponse.json(
    {
      success: true,
      ...(pendingReview ? { message: IMAGE_REVIEW_MESSAGE } : {}),
      data: {
        id: thread.id,
        title: thread.title,
        created_at: thread.created_at,
        author_id: null,
        status: thread.status ?? status,
      },
    },
    { status: 201 }
  );
}
