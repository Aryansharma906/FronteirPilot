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
    description: "Drafts viral, high-converting founder LinkedIn posts using verified 2026 hook formulas (F1-F20) and founder angles.",
    category: "content_creation",
    parameters: {
      topic: { type: "string", description: "Core topic or insight" },
      hook_formula: { type: "string", description: "Optional formula name (e.g. 'F02', 'F18')" },
    },
  },
  {
    name: "linkedin-comment-drafter",
    description: "Generates high-leverage thoughtful comments or reshares with commentary from a target post URL.",
    category: "engagement",
    parameters: {
      post_text: { type: "string", description: "Target LinkedIn post text to comment on" },
      perspective: { type: "string", description: "Angle or founder perspective to take" },
    },
  },
  {
    name: "linkedin-reply-handler",
    description: "Handles LinkedIn 2-level thread flattening for single comment replies or whole-thread comment sweeps.",
    category: "engagement",
    parameters: {
      comment_text: { type: "string", description: "Incoming comment or thread context to respond to" },
    },
  },
  {
    name: "linkedin-humanizer",
    description: "Density-scored AI-tell rewriter plus --mode audit pre-publish review, --mode profile, emoji detector, detector tester, and rule explainer.",
    category: "quality_assurance",
    parameters: {
      draft_text: { type: "string", description: "Raw text to humanize or audit" },
      mode: { type: "string", description: "forensic | strict | aesthetic | all | audit | profile" },
    },
  },
  {
    name: "linkedin-hook-extractor",
    description: "Reverse-engineers which of the 20 canonical 2026 hook formulas a viral post uses and outputs a blank template.",
    category: "research",
    parameters: {
      post_url: { type: "string", description: "LinkedIn post URL or post text" },
    },
  },
  {
    name: "linkedin-content-planner",
    description: "Generates a 7-day LinkedIn content plan with pillars, hook formulas, posting times, and daily comment targets.",
    category: "strategy",
    parameters: {
      theme: { type: "string", description: "Weekly theme or campaign focus" },
      audience: { type: "string", description: "Target audience description" },
    },
  },
  {
    name: "linkedin-thread-monitor",
    description: "Tracks which of your LinkedIn comments earned author replies in the 6-24h warm-reply window.",
    category: "monitoring",
    parameters: {
      handle: { type: "string", description: "LinkedIn profile handle" },
      window_hours: { type: "number", description: "Lookback window in hours (default 72)" },
    },
  },
  {
    name: "linkedin-engager-analytics",
    description: "Pulls post likers and commenters and segments them by ICP fit (peer, aspirational, prospect, other) with outbound lists.",
    category: "analytics",
    parameters: {
      post_url: { type: "string", description: "LinkedIn post URL to analyze" },
      icp: { type: "string", description: "Optional ICP target titles/industries" },
    },
  },
  {
    name: "linkedin-profile-optimizer",
    description: "Audits and rewrites all 9 LinkedIn profile components (headline, About, Featured, Experience, Skills) for 2026 conversion.",
    category: "branding",
    parameters: {
      goal: { type: "string", description: "clients | job_seeking | authority" },
    },
  },
  {
    name: "linkedin-employee-advocacy",
    description: "Builds a 14-day team advocacy launch playbook, cadence matrix, brand-safety SLA, and ROI model.",
    category: "growth",
    parameters: {
      team_size: { type: "number", description: "Number of active team advocates" },
      goal: { type: "string", description: "reach | pipeline | recruiting | thought_leadership" },
    },
  },
  {
    name: "linkedin-repurposer",
    description: "Rebuilds tweets, threads, YouTube scripts, blogs, or milestones into native 900-1300 char LinkedIn posts.",
    category: "content_creation",
    parameters: {
      source_text: { type: "string", description: "Original source content to repurpose" },
      goal: { type: "string", description: "comments | reposts | likes | saves" },
    },
  },
  {
    name: "linkedin-interviewer",
    description: "Interviews the user to populate references/story-bank.md with real numbers, scars, and turning points or build a post spine.",
    category: "story_bank",
    parameters: {
      mode: { type: "string", description: "bank | post" },
      topic: { type: "string", description: "Optional single-post topic for --mode post" },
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
          version: "1.1.30",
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
