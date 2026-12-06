/**
 * FrontierPilot 2.0 — Self-Learning Telemetry & Calibration API (/api/learning/*)
 */
import {
  computeLearningInsights,
  getLearningState,
  recordLearningEvent,
  saveLearningState,
} from "./_store.mjs";
import { verifyApiAuth } from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Hermes-Key",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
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

  // GET /api/learning or /api/learning/insights
  if (req.method === "GET") {
    const insights = await computeLearningInsights();
    return jsonResponse({ success: true, ...insights });
  }

  // POST /api/learning/sync -> merge external Python SelfLearningEngine profile
  if (req.method === "POST" && pathname.endsWith("/sync")) {
    const body = await req.json().catch(() => ({}));
    const state = await getLearningState();
    if (body.profile && typeof body.profile === "object") {
      state.external_profile = body.profile;
      await saveLearningState(state);
    }
    return jsonResponse({ success: true, updated_at: state.updated_at });
  }

  // POST /api/learning/feedback -> record explicit outcome/engagement feedback
  if (req.method === "POST" && pathname.endsWith("/feedback")) {
    const body = await req.json().catch(() => ({}));
    const domain = String(body.domain || "hook_formula");
    const itemKey = String(body.item_key || "Standard Hook");
    const outcome = String(body.outcome || "approved");
    const reward = body.reward !== undefined ? Number(body.reward) : 0.85;
    const state = await recordLearningEvent(domain, itemKey, outcome, reward, body.metadata || {});
    return jsonResponse({ success: true, updated_at: state.updated_at });
  }

  return jsonResponse({ success: false, error: "Not found" }, 404);
};

export const config = {
  path: ["/api/learning", "/api/learning/*"],
};
