/**
 * FrontierPilot 2.0 — Serverless LinkedIn Autonomous Creator Studio API
 * Persists drafts in Netlify Blobs and publishes via LinkedIn REST API / Publora.
 */

import {
  getDraftById,
  getDrafts,
  getLearningState,
  getOpportunities,
  prependDraft,
  updateDraft,
  deleteDraft,
  recordDraftLearning,
  selectTopicFromLearning,
} from "./_store.mjs";
import {
  approveAndPublishDraft,
  buildSlackApprovalBlocks,
  generatePostWithGemini,
  getDefaultScheduleSlot,
  getSiteUrl,
  rejectDraft,
  scrubVoiceBlacklist,
  sendSlackMessage,
  verifyApiAuth,
  verifyTapSignature,
} from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Hermes-Key",
};

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function htmlTapResponse(title, badge, bg, message, siteUrl) {
  const safeTitle = escapeHtml(title);
  const safeBadge = escapeHtml(badge);
  const safeMsg = escapeHtml(message);
  const safeUrl = escapeHtml(siteUrl);
  const html = `<!DOCTYPE html>
<html>
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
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
    <div class="badge">${safeBadge}</div>
    <h2>${safeTitle}</h2>
    <p>${safeMsg}</p>
    <a href="${safeUrl}" class="btn">📱 Open Approval Studio</a>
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
  const pathname = url.pathname.replace(/\/+$/, "");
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
      return htmlTapResponse("Unauthorized", "🔒 Access Denied", "#ef4444", "Invalid or missing 1-tap signature.", siteUrl);
    }
    const res = await approveAndPublishDraft(draftId, "Aryan (Mobile 1-Tap)", null, siteUrl);
    const topic = res.draft?.topic || draftId;
    if (res.success) {
      return htmlTapResponse(topic, "✅ Approved & Published", "#10b981", `Dispatched via ${res.backend} (${res.publora_id}).`, siteUrl);
    }
    return htmlTapResponse(topic, "⚠️ Approval Note", "#f59e0b", res.error || "Could not publish draft.", siteUrl);
  }

  // 2. 1-Tap Mobile Reject: GET /api/drafts/:id/reject-tap
  if (req.method === "GET" && pathname.endsWith("/reject-tap")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const sig = url.searchParams.get("sig") || "";
    if (!verifyTapSignature(draftId, "reject", sig)) {
      return htmlTapResponse("Unauthorized", "🔒 Access Denied", "#ef4444", "Invalid or missing 1-tap signature.", siteUrl);
    }
    const res = await rejectDraft(draftId, "Aryan (Mobile 1-Tap)", siteUrl);
    return htmlTapResponse(res.draft?.topic || draftId, "❌ Post Rejected", "#ef4444", "Draft has been archived in Netlify Blobs.", siteUrl);
  }

  // Require Bearer / X-API-Key / X-Hermes-Key auth for all remaining routes
  if (!verifyApiAuth(req)) {
    return jsonResponse({ success: false, error: "Unauthorized" }, 401);
  }

  // 3. List drafts: GET /api/drafts
  if (req.method === "GET") {
    const drafts = await getDrafts();
    return jsonResponse(drafts);
  }

  // 4. Create draft directly: POST /api/drafts or /api/drafts/create
  if (req.method === "POST" && (pathname === "/api/drafts" || pathname.endsWith("/create"))) {
    const body = await req.json().catch(() => ({}));
    const rawContent = String(body.content || "").trim();
    if (!rawContent) {
      return jsonResponse({ success: false, error: "Content is required" }, 400);
    }
    const content = scrubVoiceBlacklist(rawContent);
    const topic = String(body.topic || "General Thought Leadership").trim() || "General Thought Leadership";
    const hook = String(body.hook_formula || body.hookFormula || "Proven Hook").trim();
    const angle = String(body.angle || "Founder Perspective").trim();
    const slot = body.scheduled_time || body.scheduledTime || getDefaultScheduleSlot();
    const nowIso = new Date().toISOString();

    const newDraft = {
      id: body.id || `draft_${Date.now()}`,
      topic,
      hookFormula: hook,
      hook_formula: hook,
      angle,
      content,
      status: body.status || "pending_approval",
      version: 1,
      scheduled_time: slot,
      scheduledTime: slot,
      createdAt: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      characterCount: content.length,
      char_count: content.length,
    };

    await prependDraft(newDraft);
    return jsonResponse({ success: true, draft: newDraft });
  }

  // 5. Generate new post with Gemini: POST /api/drafts/generate
  if (req.method === "POST" && pathname.endsWith("/generate")) {
    const body = await req.json().catch(() => ({}));
    const topic = body.topic || "Autonomous engineering agents vs traditional dev workflows";
    const hook = body.hook_formula || body.hookFormula || "Direct Contrast";
    const existingDrafts = await getDrafts();
    const avoidOpenings = existingDrafts.slice(0, 5).map((d) => String(d.content || "").split("\n")[0]).filter(Boolean);
    const generatedText = await generatePostWithGemini(topic, {
      hookFormula: hook,
      style: body.style,
      instructions: body.instructions,
      avoidOpenings,
    });
    const slot = getDefaultScheduleSlot();
    const nowIso = new Date().toISOString();

    const newDraft = {
      id: `draft_${Date.now()}`,
      topic,
      hookFormula: hook,
      hook_formula: hook,
      angle: body.angle || "Gemini Autonomous Generation",
      content: generatedText,
      status: "pending_approval",
      version: 1,
      scheduled_time: slot,
      scheduledTime: slot,
      createdAt: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      characterCount: generatedText.length,
      char_count: generatedText.length,
    };

    await prependDraft(newDraft);
    const blocks = buildSlackApprovalBlocks(newDraft, siteUrl);
    await sendSlackMessage(`📝 New LinkedIn Post ready for approval: ${topic}`, blocks).catch(() => {});

    return jsonResponse({ success: true, draft: newDraft });
  }

  // 5b. Autonomous scheduler: POST/GET /api/drafts/auto-schedule
  if ((req.method === "POST" || req.method === "GET") && pathname.endsWith("/auto-schedule")) {
    const baseTopics = [
      "Why deterministic state machines beat prompt-only guardrails in production AI",
      "Designing zero-leak CI/CD gates and atomic persistence for solo-founder systems",
      "Latency vs safety trade-offs in multi-model LLM inference cascades",
      "How 1-tap human-in-the-loop Slack workflows replace manual content ops",
      "Unit economics of running autonomous career & publishing agents on serverless edge",
      "Why adversarial prompt-injection red-teaming belongs in every CI pipeline",
      "What evaluating frontier LLMs at Handshake taught me about grading rubrics",
      "Building resilient fallback chains when primary LLM APIs rate-limit (429/503)",
      "Why proof-of-work 90-day PRDs outperform 500 cold resume applications",
      "How Bayesian bandit feedback loops stop AI content engines from going stale",
      "Debugging silent serverless cache drift across distributed edge containers",
      "Why small engineering teams with automated telemetry ship faster than 50-person agencies",
    ];
    const [state, drafts, opps] = await Promise.all([getLearningState(), getDrafts(), getOpportunities()]);
    const oppTopics = (opps || [])
      .slice(0, 6)
      .map((o) => `Engineering lessons for ${o.organization || "Frontier Labs"} — ${o.title || "AI Systems"}`);
    const autoTopics = [...baseTopics, ...oppTopics];
    const topic = selectTopicFromLearning(autoTopics, state, drafts);

    const hookPool = [
      "F01 Platform Risk Anaphora",
      "F02 R.I.P. Category Obituary",
      "F03 Year-over-Year Pivot",
      "F05 Self-Proving Meta",
      "F09 Curiosity-Gap Teaser",
      "F10 Contrarian + Historical Receipts",
      "F17 Controlled A/B Anecdote",
      "F18 False-Binary Dissolve",
      "F19 Anecdote-Meets-Evidence Bridge",
    ];
    const lastHook = String(drafts[0]?.hook_formula || drafts[0]?.hookFormula || "");
    const freshHooks = hookPool.filter((h) => h !== lastHook);
    const hook = freshHooks[Math.floor(Math.random() * freshHooks.length)] || hookPool[0];

    const slot = getDefaultScheduleSlot();
    const avoidOpenings = drafts.slice(0, 5).map((d) => String(d.content || "").split("\n")[0]).filter(Boolean);
    const generatedText = await generatePostWithGemini(topic, { hookFormula: hook, avoidOpenings });
    const nowIso = new Date().toISOString();

    const newDraft = {
      id: `draft_${Date.now()}`,
      topic,
      hookFormula: hook,
      hook_formula: hook,
      angle: "Autonomous Edge Scheduled Generation",
      content: generatedText,
      status: "pending_approval",
      version: 1,
      scheduled_time: slot,
      scheduledTime: slot,
      createdAt: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      characterCount: generatedText.length,
      char_count: generatedText.length,
    };

    await prependDraft(newDraft);
    const blocks = buildSlackApprovalBlocks(newDraft, siteUrl);
    await sendSlackMessage(`🤖 *[FrontierPilot Auto-Schedule]* Draft queued: ${topic}`, blocks).catch(() => {});

    return jsonResponse({
      success: true,
      draft: newDraft,
      message: "Autonomous post successfully generated and scheduled!",
    });
  }

  // 6. Repurpose Career Milestone into LinkedIn Post: POST /api/drafts/repurpose
  if (req.method === "POST" && pathname.endsWith("/repurpose")) {
    const body = await req.json().catch(() => ({}));
    const title = String(body.title || "").trim();
    const details = String(body.details || "").trim();
    const sourceType = String(body.source_type || "Career Milestone").trim();
    const hook = body.hook_formula || "Contrarian Take";

    if (!title && !details) {
      return jsonResponse({ success: false, error: "Title or details required to repurpose" }, 400);
    }

    const topic = `Behind the scenes: ${title || details.slice(0, 60)}`;
    const generatedText = await generatePostWithGemini(topic, {
      hookFormula: hook,
      style: body.style,
      instructions: `Repurpose this real ${sourceType}: ${title}. Details: ${details}. Focus on concrete architectural lessons and metrics.`,
    });
    const slot = getDefaultScheduleSlot();
    const nowIso = new Date().toISOString();

    const newDraft = {
      id: `draft_${Date.now()}`,
      topic,
      hookFormula: hook,
      hook_formula: hook,
      angle: `Repurposed from ${sourceType}`,
      content: generatedText,
      status: "pending_approval",
      version: 1,
      scheduled_time: slot,
      scheduledTime: slot,
      createdAt: nowIso,
      created_at: nowIso,
      updated_at: nowIso,
      characterCount: generatedText.length,
      char_count: generatedText.length,
    };

    await prependDraft(newDraft);
    return jsonResponse({ success: true, draft: newDraft });
  }

  // 7. Reschedule all unpublished approved drafts: POST /api/drafts/reschedule-pending
  if (req.method === "POST" && pathname.endsWith("/reschedule-pending")) {
    const drafts = await getDrafts();
    const candidates = drafts.filter((d) => d.status === "approved" && !d.publora_id);
    const results = [];
    let slotMs = Date.now() + 15 * 60 * 1000;
    for (const d of candidates) {
      const iso = new Date(slotMs).toISOString().replace(/\.\d{3}Z$/, "Z");
      const res = await approveAndPublishDraft(d.id, "Aryan (Cloud Reschedule)", iso, siteUrl);
      results.push({ id: d.id, topic: d.topic, scheduled_time: iso, success: res.success, error: res.error });
      slotMs += 4 * 60 * 60 * 1000;
    }
    return jsonResponse({ success: true, rescheduled: results.length, results });
  }

  // 8. Approve & Publish draft: POST /api/drafts/:id/approve
  if (req.method === "POST" && pathname.endsWith("/approve")) {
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

  // 9. Reject draft: POST /api/drafts/:id/reject
  if (req.method === "POST" && pathname.endsWith("/reject")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const res = await rejectDraft(draftId, "Aryan Sharma", siteUrl);
    return jsonResponse(res, res.success ? 200 : 404);
  }

  // 10. Restore draft to pending_approval: POST /api/drafts/:id/restore
  if (req.method === "POST" && pathname.endsWith("/restore")) {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 2] || "";
    const updated = await updateDraft(draftId, { status: "pending_approval" });
    if (!updated) return jsonResponse({ success: false, error: "Draft not found" }, 404);
    return jsonResponse({ success: true, draft: updated });
  }

  // 11. Edit existing draft: PUT/POST /api/drafts/:id
  if (req.method === "PUT" || req.method === "POST") {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 1] || "";
    if (!draftId || draftId === "drafts") {
      return jsonResponse({ success: false, error: "Draft ID required" }, 400);
    }
    const existing = await getDraftById(draftId);
    if (!existing) {
      return jsonResponse({ success: false, error: `Draft ${draftId} not found` }, 404);
    }
    const body = await req.json().catch(() => ({}));
    const patch = {};
    if (typeof body.content === "string" && body.content.trim()) {
      patch.content = scrubVoiceBlacklist(body.content);
      if ((existing.status === "approved" || existing.status === "scheduled") && patch.content !== existing.content) {
        patch.status = "pending_approval";
      }
    }
    if (typeof body.topic === "string" && body.topic.trim()) patch.topic = body.topic.trim();
    if (typeof body.hook_formula === "string" || typeof body.hookFormula === "string") {
      const hf = (body.hook_formula || body.hookFormula).trim();
      patch.hook_formula = hf;
      patch.hookFormula = hf;
    }
    if (typeof body.angle === "string") patch.angle = body.angle.trim();
    if (body.scheduled_time || body.scheduledTime) {
      const st = body.scheduled_time || body.scheduledTime;
      patch.scheduled_time = st;
      patch.scheduledTime = st;
    }
    if (typeof body.status === "string" && !patch.status) patch.status = body.status;

    const updated = await updateDraft(draftId, patch);
    if (patch.content && patch.content !== existing.content) {
      await recordDraftLearning(updated, "edited", "cloud_editor").catch(() => {});
    }
    return jsonResponse({ success: true, draft: updated });
  }

  // 12. Delete draft: DELETE /api/drafts/:id
  if (req.method === "DELETE") {
    const parts = pathname.split("/").filter(Boolean);
    const draftId = parts[parts.length - 1] || "";
    const removed = await deleteDraft(draftId);
    return jsonResponse(
      { success: removed, message: removed ? `Draft ${draftId} removed` : `Draft ${draftId} not found` },
      removed ? 200 : 404
    );
  }

  return jsonResponse({ success: false, error: "Method not allowed" }, 405);
};

export const config = {
  path: ["/api/drafts", "/api/drafts/*"],
};
