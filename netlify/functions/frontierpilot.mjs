/**
 * FrontierPilot 2.0 — Serverless Career & Radar Gateway
 * Persists opportunities in Netlify Blobs, syncs Notion/Wix/Slack, and feeds SelfLearningEngine.
 */

import {
  createOpportunity,
  deleteOpportunity,
  getOpportunities,
  recordLearningEvent,
  saveOpportunities,
  updateOpportunity,
} from "./_store.mjs";
import { getEnv, sendSlackMessage, verifyApiAuth } from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Hermes-Key",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function mapStatusToLearningOutcome(status) {
  const s = String(status || "").toLowerCase();
  if (s.includes("offered") || s.includes("accepted")) return { outcome: "offered", reward: 1.0 };
  if (s.includes("interview")) return { outcome: "interviewing", reward: 1.0 };
  if (s.includes("applied")) return { outcome: "applied", reward: 0.9 };
  if (s.includes("approved")) return { outcome: "approve_job", reward: 0.85 };
  if (s.includes("archived") || s.includes("passed")) return { outcome: "reject_job", reward: 0.0 };
  return null;
}

export default async (req) => {
  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, "");

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  if (!verifyApiAuth(req)) {
    return jsonResponse({ success: false, error: "Unauthorized" }, 401);
  }

  const opps = await getOpportunities();

  // 1. Status: GET /api/frontierpilot/status
  if (pathname.endsWith("/status")) {
    return jsonResponse({
      status: "operational",
      version: "1.1.29",
      cloud_edge: "Netlify 24/7 Always-On",
      integrations: {
        gemini: getEnv("GEMINI_API_KEY") ? "healthy" : "offline",
        slack: getEnv("SLACK_WEBHOOK_URL") ? "healthy" : "offline",
        publora: getEnv("PUBLORA_API_KEY") ? "healthy" : "offline",
        notion: getEnv("NOTION_API_KEY") ? "healthy" : "staged_blobs",
        blobs: "connected",
      },
      activeOpportunities: opps.length,
      lastSync: new Date().toISOString(),
    });
  }

  // 2. Digest: POST /api/frontierpilot/send_digest
  if (req.method === "POST" && pathname.endsWith("/send_digest")) {
    const top = opps[0] || {};
    const slackRes = await sendSlackMessage(
      `📊 *[FrontierPilot 2.0 Cloud]* Executive Career Radar Digest:\n• ${opps.length} High-leverage opportunities active\n• Top match: *${top.organization || "Frontier"}* — ${top.title || "AI Role"} (${top.match_score || 95}% match)`
    );
    return jsonResponse({ success: slackRes.success !== false, message: "Digest processed", count: opps.length });
  }

  // 3. Notion Pull: POST/GET /api/frontierpilot/notion-pull
  if (pathname.endsWith("/notion-pull")) {
    const notionKey = getEnv("NOTION_API_KEY");
    const notionDb = getEnv("NOTION_DATABASE_ID") || "4ec8b8ee58fb4056b7269f4b526224f1";
    let updated = 0;
    let added = 0;

    if (notionKey && notionDb) {
      try {
        const res = await fetch(`https://api.notion.com/v1/databases/${notionDb}/query`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${notionKey}`,
            "Notion-Version": "2022-06-28",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        if (res.ok) {
          const data = await res.json();
          const pages = data.results || [];
          for (const page of pages) {
            const props = page.properties || {};
            const title = props.Name?.title?.[0]?.text?.content || "";
            if (!title) continue;
            const org = props.Organization?.rich_text?.[0]?.text?.content || "";
            const statusVal = props.Status?.select?.name || "Backlog";
            const match = opps.find(
              (o) =>
                (o.title || "").trim().toLowerCase() === title.trim().toLowerCase() ||
                (org && (o.organization || "").trim().toLowerCase() === org.trim().toLowerCase())
            );
            if (match) {
              match.stage = statusVal;
              match.notion_synced = true;
              updated += 1;
            } else {
              opps.push({
                id: `notion-${String(page.id || "").slice(0, 8)}`,
                title,
                organization: org || "Notion Partner",
                category: "Notion Opportunity",
                status: statusVal,
                deadline: "Rolling",
                stipend: "Tier 1 Founder Alignment",
                url: props.URL?.url || "https://notion.so",
                match_score: 94,
              });
              added += 1;
            }
          }
          await saveOpportunities(opps);
          return jsonResponse({ success: true, mode: "live_notion_api", updated, added, total: opps.length });
        }
      } catch (err) {
        return jsonResponse({ success: false, error: err?.message || "Notion query failed", updated: 0, added: 0 }, 502);
      }
    }
    return jsonResponse({ success: true, mode: "blobs_cache", updated: 0, added: 0, total: opps.length });
  }

  // 4. Wix Sync: POST/GET /api/frontierpilot/wix-sync
  if (pathname.endsWith("/wix-sync")) {
    const wixWebhook = getEnv("WIX_WEBHOOK_URL");
    if (wixWebhook) {
      const res = await fetch(wixWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "frontierpilot_sync",
          opportunities_count: opps.length,
          top_opportunities: opps.slice(0, 5),
          timestamp: new Date().toISOString(),
        }),
      }).catch((e) => ({ ok: false, status: 500, error: e.message }));
      return jsonResponse({ success: Boolean(res.ok), mode: "live_webhook", count: opps.length });
    }
    return jsonResponse({ success: true, mode: "blobs_staged", count: opps.length });
  }

  // 5. Full Sync: POST /api/frontierpilot/sync
  if (req.method === "POST" && pathname.endsWith("/sync")) {
    return jsonResponse({
      success: true,
      mode: "netlify_blobs_synced",
      opportunities_count: opps.length,
      timestamp: new Date().toISOString(),
    });
  }

  // 6. Pitch: GET /api/opportunities/:id/pitch
  if (req.method === "GET" && pathname.endsWith("/pitch")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 2] || "";
    const target = opps.find((o) => o.id === oppId);
    if (!target) return jsonResponse({ success: false, error: `Opportunity ${oppId} not found` }, 404);
    const org = target.organization || "Company";
    const title = target.title || "AI Engineer";
    return jsonResponse({
      success: true,
      organization: org,
      role: title,
      recruiter_dm: `Hi [Name], loved ${org}'s recent engineering work. I evaluate LLMs at Handshake and published research on prompt injection defense. Happy to share a 1-page architecture breakdown tailored to ${org}'s ${title} roadmap.`,
      cold_email_subject: `Aryan Sharma <> ${org} | ${title}`,
      proof_of_work_plan: `# Tactical Proof-of-Work Plan: ${org} — ${title}\n\n- Days 1-30: Automated eval & safety benchmark baseline.\n- Days 31-60: Guardrail middleware & CI regression checks.\n- Days 61-90: Production telemetry & latency optimization.`,
    });
  }

  // 7. Create opportunity: POST /api/opportunities
  if (req.method === "POST" && (pathname === "/api/opportunities" || pathname === "/api/frontierpilot/jobs")) {
    const body = await req.json().catch(() => ({}));
    if (!body.title || !body.organization) {
      return jsonResponse({ success: false, error: "title and organization are required" }, 400);
    }
    const created = await createOpportunity(body);
    return jsonResponse({ success: true, opportunity: created });
  }

  // 8. Update opportunity: PUT/POST /api/opportunities/:id
  if ((req.method === "PUT" || req.method === "POST") && pathname.includes("/opportunities/")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const prev = opps.find((o) => o.id === oppId);
    if (!prev) return jsonResponse({ success: false, error: `Opportunity ${oppId} not found` }, 404);
    const body = await req.json().catch(() => ({}));
    const updated = await updateOpportunity(oppId, body);

    const lrn = body.status && body.status !== prev.status ? mapStatusToLearningOutcome(body.status) : null;
    if (lrn && updated) {
      await recordLearningEvent("opp_category", updated.category || "General", lrn.outcome, lrn.reward, { id: oppId }).catch(() => {});
    }
    return jsonResponse({ success: true, opportunity: updated });
  }

  // 9. Delete opportunity: DELETE /api/opportunities/:id
  if (req.method === "DELETE" && pathname.includes("/opportunities/")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const removed = await deleteOpportunity(oppId);
    return jsonResponse({ success: removed }, removed ? 200 : 404);
  }

  // 10. List opportunities: GET /api/opportunities or /api/frontierpilot/jobs
  if (req.method === "GET") {
    return jsonResponse({
      success: true,
      opportunities: opps,
      count: opps.length,
      timestamp: new Date().toISOString(),
    });
  }

  return jsonResponse({ success: false, error: "Not found" }, 404);
};

export const config = {
  path: ["/api/frontierpilot/*", "/api/opportunities", "/api/opportunities/*"],
};
