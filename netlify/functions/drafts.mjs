/**
 * FrontierPilot 2.0 — Serverless LinkedIn Autonomous Creator Studio API
 * Persists drafts in Netlify Blobs and publishes via LinkedIn REST API / Publora.
 */

import { getDrafts, prependDraft, deleteDraft } from "./_store.mjs";
import {
  approveAndPublishDraft,
  buildSlackApprovalBlocks,
  generatePostWithGemini,
  getDefaultScheduleSlot,
  getSiteUrl,
  rejectDraft,
  sendSlackMessage,
  verifyApiAuth,
  verifyTapSignature,
} from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function htmlTapResponse(title, badge, bg, message, siteUrl) {
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #0f172a; color: #f8fafc; padding: 24px; text-align: center; }
    .card { background: #1e293b; border-radius: 16px; padding: 32px 24px; max-width: 480px; margin: 40px auto; box-shadow: 0 10px 25px rgba(0,0,0,0.5); }
    .badge { display: inline-block; background: ${bg}; color: white; padding: 8px 18px; border-radius: 9999px; font-weight: 700; font-size: 16px; margin-bottom: 20px; }
    h2 { font-size: 20px; margin-bottom: 12px; line-height: 1.4; }
    p { color: #94a3b8; font-size: 14px; line-height: 1.6; margin-bottom: 28px; }
    a.btn { display: inline-block; background: #3b82f6; color: white; padding: 12px 24px; border-radius: 10px; text-decoration: none; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${badge}</div>
    <h2>${title}</h2>
    <p>${message}</p>
    <a href="${siteUrl}" class="btn">📱 Open Approval Studio</a>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export default async (req) => {
  const url = new URL(req.url);
  const pathname = url.pathname;
  const siteUrl = getSiteUrl(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // 1. 1-Tap Mobile Approval: GET /api/drafts/:id/approve-tap
  if (req.method === "GET" && pathname.endsWith("/approve-tap")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const sig = url.searchParams.get("sig") || "";
    if (!verifyTapSignature(draftId, "approve", sig)) {
      return htmlTapResponse(
        "Unauthorized",
        "🔒 Access Denied",
        "#ef4444",
        "Invalid or missing 1-tap signature.",
        siteUrl
      );
    }
    const res = await approveAndPublishDraft(draftId, "Aryan (Mobile 1-Tap)", null, siteUrl);
    const topic = res.draft?.topic || draftId;
    if (res.success) {
      return htmlTapResponse(
        topic,
        "✅ Approved & Published",
        "#10b981",
        `Dispatched via ${res.backend} (${res.publora_id}).`,
        siteUrl
      );
    }
    return htmlTapResponse(
      topic,
      "⚠️ Approval Note",
      "#f59e0b",
      res.error || "Could not publish draft.",
      siteUrl
    );
  }

  // 2. 1-Tap Mobile Reject: GET /api/drafts/:id/reject-tap
  if (req.method === "GET" && pathname.endsWith("/reject-tap")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const sig = url.searchParams.get("sig") || "";
    if (!verifyTapSignature(draftId, "reject", sig)) {
      return htmlTapResponse(
        "Unauthorized",
        "🔒 Access Denied",
        "#ef4444",
        "Invalid or missing 1-tap signature.",
        siteUrl
      );
    }
    const res = await rejectDraft(draftId, "Aryan (Mobile 1-Tap)", siteUrl);
    return htmlTapResponse(
      res.draft?.topic || draftId,
      "❌ Post Rejected",
      "#ef4444",
      "Draft has been archived in Netlify Blobs.",
      siteUrl
    );
  }

  // All remaining /api/drafts endpoints require Bearer / x-api-key auth
  if (!verifyApiAuth(req)) {
    return jsonResponse({ success: false, error: "Unauthorized" }, 401);
  }

  // 3. List drafts: GET /api/drafts
  if (req.method === "GET") {
    const drafts = await getDrafts();
    return jsonResponse(drafts);
  }

  // 4. Generate new post with Gemini: POST /api/drafts/generate
  if (req.method === "POST" && pathname.includes("/generate")) {
    const body = await req.json().catch(() => ({}));
    const topic = body.topic || "Autonomous engineering agents vs traditional dev workflows";
    const generatedText = await generatePostWithGemini(topic);

    const newDraft = {
      id: `draft_${Date.now()}`,
      topic,
      hookFormula: "Direct Contrast",
      hook_formula: "Direct Contrast",
      content: generatedText,
      status: "pending_approval",
      scheduled_time: getDefaultScheduleSlot(),
      scheduledTime: getDefaultScheduleSlot(),
      createdAt: new Date().toISOString(),
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      characterCount: generatedText.length,
      char_count: generatedText.length,
    };

    await prependDraft(newDraft);

    const blocks = buildSlackApprovalBlocks(newDraft, siteUrl);
    await sendSlackMessage(`📝 New LinkedIn Post ready for approval: ${topic}`, blocks).catch(() => {});

    return jsonResponse({ success: true, draft: newDraft });
  }

  // 5. Reschedule all unpublished approved drafts: POST /api/drafts/reschedule-pending
  if (req.method === "POST" && pathname.includes("/reschedule-pending")) {
    const drafts = await getDrafts();
    const candidates = drafts.filter(
      (d) => (d.status === "approved" || d.status === "pending_approval") && !d.publora_id
    );
    const results = [];
    let slotMs = Date.now() + 15 * 60 * 1000;
    for (const d of candidates) {
      if (d.status !== "approved") continue;
      const iso = new Date(slotMs).toISOString().replace(/\.\d{3}Z$/, "Z");
      const res = await approveAndPublishDraft(d.id, "Aryan (Cloud Reschedule)", iso, siteUrl);
      results.push({ id: d.id, topic: d.topic, scheduled_time: iso, success: res.success, error: res.error });
      slotMs += 4 * 60 * 60 * 1000;
    }
    return jsonResponse({ success: true, rescheduled: results.length, results });
  }

  // 6. Approve & Publish draft: POST /api/drafts/:id/approve
  if (req.method === "POST" && pathname.includes("/approve")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const body = await req.json().catch(() => ({}));
    const res = await approveAndPublishDraft(
      draftId,
      "Aryan Sharma",
      body.scheduled_time || body.scheduledTime || null,
      siteUrl
    );
    return jsonResponse(res, res.draft ? 200 : 404);
  }

  // 7. Reject draft: POST /api/drafts/:id/reject
  if (req.method === "POST" && pathname.includes("/reject")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const res = await rejectDraft(draftId, "Aryan Sharma", siteUrl);
    return jsonResponse(res, res.success ? 200 : 404);
  }

  // 8. Delete draft: DELETE /api/drafts/:id
  if (req.method === "DELETE") {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 1] || "";
    const removed = await deleteDraft(draftId);
    return jsonResponse({ success: removed, message: removed ? `Draft ${draftId} removed` : `Draft ${draftId} not found` });
  }

  const drafts = await getDrafts();
  return jsonResponse(drafts);
};

export const config = {
  path: ["/api/drafts", "/api/drafts/*"],
};
