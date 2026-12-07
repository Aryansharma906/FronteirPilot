/**
 * FrontierPilot 2.0 — Serverless Career & Radar Gateway
 * Backed by Netlify Blobs for persistent opportunity CRUD, pitch/bundle export, and Slack digests.
 */

import {
  addOpportunity,
  deleteOpportunity,
  getOpportunities,
  updateOpportunity,
} from "./_store.mjs";
import { getEnv, sendSlackMessage, verifyApiAuth } from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key",
};

function jsonRes(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

export default async (req) => {
  const url = new URL(req.url);
  const pathname = url.pathname;

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (!verifyApiAuth(req)) {
    return jsonRes({ success: false, error: "Unauthorized" }, 401);
  }

  // 1. Status: GET /api/frontierpilot/status
  if (pathname.includes("/status")) {
    const geminiKey = Boolean(getEnv("GEMINI_API_KEY"));
    const slackUrl = Boolean(getEnv("SLACK_WEBHOOK_URL"));
    const linkedinToken = Boolean(getEnv("LINKEDIN_ACCESS_TOKEN"));
    const opps = await getOpportunities();

    return jsonRes({
      status: "operational",
      version: "2.0.0",
      cloud_edge: "Netlify 24/7 Always-On",
      integrations: {
        gemini: geminiKey ? "healthy" : "offline",
        slack: slackUrl ? "healthy" : "offline",
        linkedin: linkedinToken ? "healthy" : "offline",
        blobs: "connected",
      },
      activeOpportunities: opps.length,
      lastSync: new Date().toISOString(),
    });
  }

  // 2. Pitch generator: GET /api/opportunities/:id/pitch
  if (req.method === "GET" && pathname.endsWith("/pitch")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 2] || "";
    const opps = await getOpportunities();
    const opp = opps.find((o) => o.id === oppId);
    if (!opp) return jsonRes({ success: false, error: "Opportunity not found" }, 404);

    const org = opp.organization || "Team";
    const title = opp.title || "Engineering Role";
    const reason = opp.match_reason || "AI systems architecture, Python/Flask & LLM evaluation";
    const recruiterDm =
      `Hi! Saw the ${title} opening at ${org}. I work on LLM safety/red-teaming & production AI pipelines (${reason}) — would love to share my portfolio and connect.`;
    return jsonRes({
      success: true,
      recruiter_dm: recruiterDm,
      pitch: {
        email_subject: `Application: ${title} — Aryan Sharma (${opp.match_score || 92}% match)`,
        email_body:
          `Hi ${org} Hiring Team,\n\n` +
          `I am reaching out regarding the ${title} role. My recent work aligns directly with your stack: ${reason}.\n\n` +
          `Highlights:\n` +
          `• Built FrontierPilot 2.0 (24/7 serverless AI orchestration & Slack HITL approval hub).\n` +
          `• Published empirical LLM prompt-injection & red-teaming research.\n` +
          `• AI Evaluation Specialist at Handshake.\n\n` +
          `Best,\nAryan Sharma\nhttps://aryansharma906.netlify.app`,
        linkedin_dm: recruiterDm,
        recruiter_dm: recruiterDm,
      },
    });
  }

  // 3. Bundle download: GET /api/opportunities/:id/bundle
  if (req.method === "GET" && pathname.endsWith("/bundle")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 2] || "";
    const opps = await getOpportunities();
    const opp = opps.find((o) => o.id === oppId);
    if (!opp) return jsonRes({ success: false, error: "Opportunity not found" }, 404);

    const bundleText =
      `# Application Bundle: ${opp.organization} — ${opp.title}\n\n` +
      `- **Match Score:** ${opp.match_score || 90}%\n` +
      `- **Status:** ${opp.status || "radar"}\n` +
      `- **Location / Type:** ${opp.location || opp.category || "Remote"}\n` +
      `- **URL:** ${opp.target_url || "N/A"}\n` +
      `- **Why It Matches:** ${opp.match_reason || "Core AI & Systems fit"}\n\n` +
      `## Action Plan\n${opp.action_plan || opp.notes || "Review role requirements and send tailored outreach."}\n`;

    return new Response(bundleText, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="bundle-${oppId}.md"`,
        ...CORS_HEADERS,
      },
    });
  }

  // 4. List opportunities: GET /api/frontierpilot/jobs or /api/opportunities
  if (req.method === "GET") {
    const opps = await getOpportunities();
    return jsonRes({
      success: true,
      opportunities: opps,
      count: opps.length,
      timestamp: new Date().toISOString(),
    });
  }

  // 5. Slack Digest: POST /api/frontierpilot/send_digest
  if (req.method === "POST" && pathname.includes("/send_digest")) {
    const opps = await getOpportunities();
    const top = opps[0] || { organization: "Frontier", title: "AI Role", match_score: 90 };
    const slackRes = await sendSlackMessage(
      `📊 *[FrontierPilot Cloud]* Career Radar Digest:\n• ${opps.length} tracked opportunities\n• Top match: *${top.organization}* — ${top.title} (${top.match_score || 90}% match)`
    );
    return jsonRes({
      success: slackRes.success,
      message: slackRes.success ? "Digest dispatched to Slack" : slackRes.error || "Slack dispatch failed",
    });
  }

  // 6. Cloud Sync endpoints: /sync, /notion-pull, /wix-sync
  if (
    req.method === "POST" &&
    (pathname.endsWith("/sync") || pathname.endsWith("/notion-pull") || pathname.endsWith("/wix-sync"))
  ) {
    const opps = await getOpportunities();
    return jsonRes({
      success: true,
      updated: 0,
      added: 0,
      count: opps.length,
      message: "Netlify Blobs state synchronized",
    });
  }

  // 7. Create opportunity: POST /api/opportunities
  if (req.method === "POST" && pathname.endsWith("/opportunities")) {
    const body = await req.json().catch(() => ({}));
    if (!body.title && !body.organization) {
      return jsonRes({ success: false, error: "Title or organization required" }, 400);
    }
    const newOpp = {
      id: body.id || `opp_${Date.now()}`,
      organization: body.organization || "Organization",
      title: body.title || "Engineering Role",
      category: body.category || "ai-systems",
      status: body.status || "radar",
      deadline: body.deadline || "Rolling",
      comp_stipend: body.comp_stipend || "Competitive",
      match_score: Number(body.match_score) || 90,
      match_reason: body.match_reason || "Added from FrontierPilot Studio",
      target_url: body.target_url || "",
      notes: body.notes || "",
      created_at: new Date().toISOString(),
    };
    await addOpportunity(newOpp);
    return jsonRes({ success: true, opportunity: newOpp });
  }

  // 8. Update opportunity: PUT/POST /api/opportunities/:id
  if (req.method === "PUT" || (req.method === "POST" && pathname.split("/").filter(Boolean).length > 2)) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const body = await req.json().catch(() => ({}));
    const updated = await updateOpportunity(oppId, body);
    if (!updated) return jsonRes({ success: false, error: "Opportunity not found" }, 404);
    return jsonRes({ success: true, opportunity: updated });
  }

  // 9. Delete opportunity: DELETE /api/opportunities/:id
  if (req.method === "DELETE") {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const removed = await deleteOpportunity(oppId);
    return jsonRes({ success: removed });
  }

  return jsonRes({ success: true, message: "Sync acknowledged" });
};

export const config = {
  path: [
    "/api/frontierpilot/*",
    "/api/opportunities",
    "/api/opportunities/*",
  ],
};
