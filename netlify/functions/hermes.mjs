/**
 * FrontierPilot 2.0 — Hermes Agent Autonomous Integration Gateway
 *
 * Provides an always-on serverless bridge for Nous Research's Hermes Agent.
 * Fail-closed authentication: requires HERMES_API_KEY (or FRONTIER_MASTER_PIN)
 * for protected task dispatch & redeploy endpoints.
 */

import crypto from "node:crypto";
import { prependDraft } from "./_store.mjs";
import {
  buildSlackApprovalBlocks,
  generatePostWithGemini,
  getDefaultScheduleSlot,
  getEnv,
  getSiteUrl,
  sendSlackMessage,
} from "./_publisher.mjs";

const SKILLS_CATALOG = [
  {
    name: "linkedin-post-writer",
    description: "Drafts viral, high-converting founder LinkedIn posts using verified 2026 hook formulas.",
    category: "content_creation",
    parameters: {
      topic: { type: "string", description: "Core topic or insight" },
      hook_formula: { type: "string", description: "Optional formula name (e.g. 'F02', 'F18')" },
    },
  },
  {
    name: "linkedin-comment-drafter",
    description: "Generates high-leverage thoughtful comments that get pinned and earn author profile visits.",
    category: "engagement",
    parameters: {
      post_text: { type: "string", description: "Target LinkedIn post text to comment on" },
      perspective: { type: "string", description: "Angle or founder perspective to take" },
    },
  },
  {
    name: "linkedin-reply-handler",
    description: "Manages comments and threads, formulating insightful author replies to build authority.",
    category: "engagement",
    parameters: {
      comment_text: { type: "string", description: "Incoming comment to respond to" },
    },
  },
  {
    name: "linkedin-humanizer",
    description: "Audits and humanizes AI drafts, eliminating corporate jargon, robotic cadence, and banned vocabulary.",
    category: "quality_assurance",
    parameters: {
      draft_text: { type: "string", description: "Raw text to humanize" },
    },
  },
  {
    name: "frontierpilot-career-radar",
    description: "Scans and evaluates high-leverage executive AI, Systems & Founder engineering roles.",
    category: "career_automation",
    parameters: {
      min_match_score: { type: "number", description: "Minimum match threshold (0-100)" },
    },
  },
  {
    name: "frontierpilot-outreach-engine",
    description: "Generates bespoke recruiter direct messages and cold pitches using recipient background receipts.",
    category: "career_automation",
    parameters: {
      company: { type: "string", description: "Target company name" },
      role: { type: "string", description: "Role title" },
      contact_name: { type: "string", description: "Hiring manager or recruiter name" },
    },
  },
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Hermes-Key, X-API-Key",
};

function safeEqual(aStr, bStr) {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(aStr, "utf8");
  const b = Buffer.from(bStr, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function checkAuth(req) {
  const expectedKey = getEnv("HERMES_API_KEY");
  const fallbackPin = getEnv("FRONTIER_MASTER_PIN");
  if (!expectedKey && !fallbackPin) return false; // Fail-closed when unconfigured

  const authHeader = req.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  const xKey = (req.headers.get("x-hermes-key") || req.headers.get("x-api-key") || "").trim();

  return (
    (expectedKey && (safeEqual(token, expectedKey) || safeEqual(xKey, expectedKey))) ||
    (fallbackPin && (safeEqual(token, fallbackPin) || safeEqual(xKey, fallbackPin)))
  );
}

export default async (req) => {
  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, "");
  const siteUrl = getSiteUrl(req.url);

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // 1. Status / Discovery: GET /api/hermes or /api/hermes/status
  if (req.method === "GET" && (pathname === "/api/hermes" || pathname === "/api/hermes/status")) {
    return new Response(
      JSON.stringify(
        {
          agent_gateway: "Hermes Agent Autonomous Bridge",
          status: "online",
          version: "1.1.29",
          runtime: "Netlify 24/7 Always-On Edge",
          authenticated: checkAuth(req),
          capabilities: [
            "autonomous_post_generation",
            "interactive_slack_approval",
            "career_radar_evaluation",
            "self_learning_insights",
            "skill_catalog_discovery",
            "automated_redeploy",
          ],
          endpoints: {
            skills: "/api/hermes/skills",
            dispatch: "/api/hermes/dispatch",
            redeploy: "/api/hermes/redeploy",
            learning: "/api/learning/insights",
          },
        },
        null,
        2
      ),
      { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  // 2. Skill Catalog: GET /api/hermes/skills
  if (req.method === "GET" && pathname.startsWith("/api/hermes/skills")) {
    return new Response(
      JSON.stringify(
        {
          count: SKILLS_CATALOG.length,
          skills: SKILLS_CATALOG,
          provider: "FrontierPilot 2.0 Engine",
        },
        null,
        2
      ),
      { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  // 3. Autonomous Task Dispatch: POST /api/hermes/dispatch
  if (req.method === "POST" && pathname.startsWith("/api/hermes/dispatch")) {
    if (!checkAuth(req)) {
      return new Response(JSON.stringify({ error: "Unauthorized: Invalid or missing Hermes API key" }), {
        status: 401,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }

    let payload = {};
    try {
      payload = await req.json();
    } catch (_) {
      return new Response(JSON.stringify({ error: "Invalid JSON payload" }), {
        status: 400,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }

    const { action, params = {} } = payload;

    if (action === "draft_post") {
      const topic = params.topic || "Why lean AI agents outperform monolithic software teams in 2026";
      const hook = params.hook_formula || "Contrarian Take";
      const postContent = await generatePostWithGemini(topic, { hookFormula: hook });
      const slot = getDefaultScheduleSlot();
      const nowIso = new Date().toISOString();

      const draft = {
        id: `draft_${Date.now()}`,
        topic,
        hookFormula: hook,
        hook_formula: hook,
        angle: "Hermes Agent Autonomous Dispatch",
        content: postContent,
        status: "pending_approval",
        version: 1,
        scheduled_time: slot,
        scheduledTime: slot,
        createdAt: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
        characterCount: postContent.length,
        char_count: postContent.length,
      };
      await prependDraft(draft);

      const blocks = buildSlackApprovalBlocks(draft, siteUrl);
      const slackRes = await sendSlackMessage(`🤖 *[Hermes Agent Dispatch]* New draft: ${topic}`, blocks);

      return new Response(
        JSON.stringify(
          {
            success: true,
            action: "draft_post",
            draft_id: draft.id,
            content: postContent,
            slack_dispatched: Boolean(slackRes.success),
            timestamp: nowIso,
          },
          null,
          2
        ),
        { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
      );
    }

    if (action === "slack_alert") {
      const message = params.message || "Hermes Agent heartbeat notification";
      const slackRes = await sendSlackMessage(`🚀 *[Hermes Agent]* ${message}`);
      return new Response(JSON.stringify({ success: true, slack_dispatched: Boolean(slackRes.success), message: "Alert sent to Slack" }), {
        status: 200,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }

    return new Response(JSON.stringify({ error: `Unknown action: ${action}` }), {
      status: 400,
      headers: { "Content-Type": "application/json", ...CORS_HEADERS },
    });
  }

  // 4. Redeployment Trigger: POST /api/hermes/redeploy
  if (req.method === "POST" && pathname.startsWith("/api/hermes/redeploy")) {
    if (!checkAuth(req)) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json", ...CORS_HEADERS },
      });
    }

    return new Response(
      JSON.stringify(
        {
          success: true,
          message: "Redeploy request registered. Pushing commits to main triggers automated Netlify rebuild & deploy.",
          site: "frontierpilot-studio.netlify.app",
          timestamp: new Date().toISOString(),
        },
        null,
        2
      ),
      { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
    );
  }

  return new Response(JSON.stringify({ error: "Not Found" }), {
    status: 404,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
};

export const config = {
  path: ["/api/hermes", "/api/hermes/*"],
};
