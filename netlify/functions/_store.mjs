/**
 * Persistent draft, opportunity, and self-learning storage backed by Netlify Blobs
 * with static seed fallback, tmp cache fallback on Blobs error, and injectable test store support.
 */
import fs from "node:fs";
import { getStore } from "@netlify/blobs";
import { DRAFTS } from "./drafts_data.mjs";
import { OPPORTUNITIES } from "./opportunities_data.mjs";

const STORE_NAME = "frontierpilot";
const DRAFTS_KEY = "drafts_queue_v1";
const OPPS_KEY = "opportunities_tracker_v1";
const LEARNING_KEY = "self_learning_state_v1";
const TMP_DRAFTS_FILE = "/tmp/frontierpilot_drafts_cache.json";

let customStore = null;
const memoryFallback = new Map();

export function __setMockStore(store) {
  customStore = store;
}

function getBlobStore() {
  if (customStore) return customStore;
  try {
    return getStore(STORE_NAME);
  } catch (err) {
    return {
      async get(key) {
        return memoryFallback.has(key) ? memoryFallback.get(key) : null;
      },
      async setJSON(key, value) {
        memoryFallback.set(key, JSON.parse(JSON.stringify(value)));
      },
    };
  }
}

// =========================================================================
// Drafts Persistence
// =========================================================================

export async function getDrafts() {
  try {
    const store = getBlobStore();
    const existing = await store.get(DRAFTS_KEY, { type: "json" });
    if (Array.isArray(existing)) {
      return existing;
    }
    const seeded = [...DRAFTS];
    await store.setJSON(DRAFTS_KEY, seeded);
    return seeded;
  } catch (err) {
    console.warn("Netlify Blobs unavailable for drafts, using fallback:", err?.message || err);
    try {
      if (fs.existsSync(TMP_DRAFTS_FILE)) {
        const cached = JSON.parse(fs.readFileSync(TMP_DRAFTS_FILE, "utf8"));
        if (Array.isArray(cached) && cached.length > 0) return cached;
      }
    } catch (_) {}
    return [...DRAFTS];
  }
}

export async function saveDrafts(drafts) {
  try {
    const store = getBlobStore();
    await store.setJSON(DRAFTS_KEY, drafts);
    try {
      fs.writeFileSync(TMP_DRAFTS_FILE, JSON.stringify(drafts, null, 2), "utf8");
    } catch (_) {}
    return true;
  } catch (err) {
    console.error("Failed to save drafts to Netlify Blobs:", err?.message || err);
    try {
      fs.writeFileSync(TMP_DRAFTS_FILE, JSON.stringify(drafts, null, 2), "utf8");
      return true;
    } catch (_) {}
    return false;
  }
}

export async function getDraftById(draftId) {
  const drafts = await getDrafts();
  return drafts.find((d) => d.id === draftId) || null;
}

export async function prependDraft(draft) {
  const drafts = await getDrafts();
  const existingIdx = drafts.findIndex((d) => d.id === draft.id);
  if (existingIdx !== -1) {
    drafts[existingIdx] = { ...drafts[existingIdx], ...draft };
  } else {
    drafts.unshift(draft);
  }
  await saveDrafts(drafts);
  return draft;
}

export async function updateDraft(draftId, patch) {
  const drafts = await getDrafts();
  const idx = drafts.findIndex((d) => d.id === draftId);
  if (idx === -1) return null;

  const prev = drafts[idx];
  const updated = {
    ...prev,
    ...patch,
    version: (prev.version || 1) + 1,
    updated_at: new Date().toISOString(),
  };
  if (typeof patch.content === "string") {
    updated.char_count = patch.content.length;
    updated.characterCount = patch.content.length;
  }
  drafts[idx] = updated;
  await saveDrafts(drafts);
  return updated;
}

export async function deleteDraft(draftId) {
  const drafts = await getDrafts();
  const filtered = drafts.filter((d) => d.id !== draftId);
  if (filtered.length === drafts.length) return false;
  await saveDrafts(filtered);
  return true;
}

// =========================================================================
// Opportunities Persistence
// =========================================================================

export async function getOpportunities() {
  try {
    const store = getBlobStore();
    const existing = await store.get(OPPS_KEY, { type: "json" });
    if (Array.isArray(existing) && existing.length > 0) {
      return existing;
    }
    const seeded = OPPORTUNITIES.map((o) => ({ ...o }));
    await store.setJSON(OPPS_KEY, seeded);
    return seeded;
  } catch (err) {
    console.warn("Netlify Blobs unavailable for opportunities, using seed:", err?.message || err);
    return OPPORTUNITIES.map((o) => ({ ...o }));
  }
}

export async function saveOpportunities(opps) {
  try {
    const store = getBlobStore();
    await store.setJSON(OPPS_KEY, opps);
    return true;
  } catch (err) {
    console.error("Failed to save opportunities to Netlify Blobs:", err?.message || err);
    return false;
  }
}

export async function createOpportunity(opp) {
  const opps = await getOpportunities();
  const record = {
    ...opp,
    id: opp.id || `opp_${Date.now().toString(36)}`,
    created_at: opp.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  opps.unshift(record);
  await saveOpportunities(opps);
  return record;
}

export async function updateOpportunity(oppId, patch) {
  const opps = await getOpportunities();
  const idx = opps.findIndex((o) => o.id === oppId);
  if (idx === -1) return null;
  const updated = {
    ...opps[idx],
    ...patch,
    updated_at: new Date().toISOString(),
  };
  opps[idx] = updated;
  await saveOpportunities(opps);
  return updated;
}

export async function deleteOpportunity(oppId) {
  const opps = await getOpportunities();
  const filtered = opps.filter((o) => o.id !== oppId);
  if (filtered.length === opps.length) return false;
  await saveOpportunities(filtered);
  return true;
}

// =========================================================================
// Self-Learning Bayesian Weights & Telemetry Persistence
// =========================================================================

function defaultLearningState() {
  return {
    version: 1,
    updated_at: new Date().toISOString(),
    weights: {},
    events: [],
    external_profile: null,
  };
}

export async function getLearningState() {
  try {
    const store = getBlobStore();
    const state = await store.get(LEARNING_KEY, { type: "json" });
    if (state && typeof state === "object" && state.weights) {
      return state;
    }
    const fresh = defaultLearningState();
    await store.setJSON(LEARNING_KEY, fresh);
    return fresh;
  } catch (err) {
    return defaultLearningState();
  }
}

export async function saveLearningState(state) {
  try {
    const store = getBlobStore();
    state.updated_at = new Date().toISOString();
    await store.setJSON(LEARNING_KEY, state);
    return true;
  } catch (err) {
    return false;
  }
}

function normalizeHookKey(hook) {
  const raw = String(hook || "").trim();
  if (!raw) return "Standard Hook";
  const m = raw.match(/^(F\d{1,2})\b/i);
  return m ? m[1].toUpperCase() : raw.slice(0, 48);
}

function classifyLengthBand(chars) {
  if (!chars || chars <= 0) return "unknown";
  if (chars < 800) return "short (<800)";
  if (chars <= 1400) return "optimal (800-1400)";
  if (chars <= 2200) return "long (1400-2200)";
  return "ultra (>2200)";
}

export async function recordLearningEvent(domain, itemKey, outcome, reward = 0.5, metadata = {}) {
  const state = await getLearningState();
  const clamped = Math.max(0, Number(reward) || 0);
  const succ = Math.min(1, clamped);
  const fail = Math.max(0, 1 - succ);

  if (!state.weights[domain]) state.weights[domain] = {};
  const prev = state.weights[domain][itemKey] || {
    alpha: 1,
    beta: 1,
    pulls: 0,
    total_reward: 0,
    last_outcome: null,
  };

  state.weights[domain][itemKey] = {
    alpha: Number((prev.alpha + succ).toFixed(4)),
    beta: Number((prev.beta + fail).toFixed(4)),
    pulls: prev.pulls + 1,
    total_reward: Number((prev.total_reward + clamped).toFixed(4)),
    last_outcome: outcome,
    updated_at: new Date().toISOString(),
  };

  state.events.unshift({
    domain,
    item_key: itemKey,
    outcome,
    reward: clamped,
    metadata,
    created_at: new Date().toISOString(),
  });
  state.events = state.events.slice(0, 150);

  await saveLearningState(state);
  return state;
}

export async function recordDraftLearning(draft, outcome, actor = "system") {
  const rewards = {
    approved: 0.85,
    scheduled: 0.9,
    published: 1.0,
    edited_approved: 0.7,
    edited: 0.55,
    rejected: 0.0,
  };
  const reward = rewards[outcome] ?? 0.5;
  const hookKey = normalizeHookKey(draft.hook_formula || draft.hookFormula);
  const angleKey = String(draft.angle || "General").slice(0, 60);
  const chars = Number(draft.char_count || draft.characterCount || (draft.content || "").length || 0);
  const band = classifyLengthBand(chars);
  const topic = String(draft.topic || "LinkedIn Post").slice(0, 120);

  await recordLearningEvent("hook_formula", hookKey, outcome, reward, { id: draft.id, topic, actor });
  await recordLearningEvent("content_angle", angleKey, outcome, reward, { id: draft.id });
  if (band !== "unknown") {
    await recordLearningEvent("length_band", band, outcome, reward, { char_count: chars });
  }
  await recordLearningEvent("topic_history", topic, outcome, reward, { hook: hookKey });
}

export function buildLearnedGuidanceFromState(state) {
  const hooksObj = state?.weights?.hook_formula || {};
  const hooks = Object.entries(hooksObj)
    .map(([k, w]) => ({ key: k, win: w.alpha / Math.max(1e-6, w.alpha + w.beta), pulls: w.pulls }))
    .filter((x) => x.pulls > 0)
    .sort((a, b) => b.win - a.win);

  const bandsObj = state?.weights?.length_band || {};
  const bands = Object.entries(bandsObj)
    .map(([k, w]) => ({ key: k, win: w.alpha / Math.max(1e-6, w.alpha + w.beta), pulls: w.pulls }))
    .filter((x) => x.pulls > 0)
    .sort((a, b) => b.win - a.win);

  const lines = [];
  if (hooks.length > 0) {
    lines.push(
      `- Top-performing hook formulas: ${hooks
        .slice(0, 3)
        .map((h) => `${h.key} (${Math.round(h.win * 100)}%)`)
        .join(", ")}`
    );
  }
  if (bands.length > 0) {
    lines.push(`- Preferred length band: ${bands[0].key}`);
  }
  return lines.length ? `SELF-LEARNING CALIBRATION:\n${lines.join("\n")}` : "";
}

export function selectTopicFromLearning(topics, state, recentDrafts = []) {
  const latestTopic = String(recentDrafts[0]?.topic || "").toLowerCase().trim();
  const recentSet = new Set(
    recentDrafts.slice(0, 14).map((d) => String(d.topic || "").toLowerCase().trim())
  );
  const topicHist = state?.weights?.topic_history || {};
  for (const k of Object.keys(topicHist)) {
    recentSet.add(k.toLowerCase().trim());
  }
  const fresh = topics.filter((t) => !recentSet.has(t.toLowerCase().trim()));
  let pool = fresh.length > 0 ? fresh : topics.filter((t) => t.toLowerCase().trim() !== latestTopic);
  if (pool.length === 0) pool = topics;
  const idx = Math.floor(Math.random() * pool.length);
  return pool[idx];
}

export async function computeLearningInsights() {
  const state = await getLearningState();
  const domains = {};
  for (const [domain, items] of Object.entries(state.weights || {})) {
    domains[domain] = Object.entries(items)
      .map(([item_key, w]) => ({
        item_key,
        ...w,
        win_rate: Number((w.alpha / Math.max(1e-6, w.alpha + w.beta)).toFixed(4)),
      }))
      .sort((a, b) => b.win_rate - a.win_rate || b.pulls - a.pulls);
  }
  const hookEvents = (state.events || []).filter((e) => e.domain === "hook_formula");
  const approvals = hookEvents.filter((e) => ["approved", "scheduled", "published", "edited_approved"].includes(e.outcome)).length;
  const rejections = hookEvents.filter((e) => e.outcome === "rejected").length;
  const total = approvals + rejections;

  return {
    generated_at: new Date().toISOString(),
    updated_at: state.updated_at,
    summary: {
      total_events_sampled: (state.events || []).length,
      approval_rate: total ? Number((approvals / total).toFixed(4)) : null,
      approvals_count: approvals,
      rejections_count: rejections,
      top_hook_formula: domains.hook_formula?.[0]?.item_key || null,
      preferred_length_band: domains.length_band?.[0]?.item_key || null,
    },
    domains,
    prompt_guidance: buildLearnedGuidanceFromState(state),
    recent_events: (state.events || []).slice(0, 15),
    external_profile: state.external_profile || null,
  };
}
