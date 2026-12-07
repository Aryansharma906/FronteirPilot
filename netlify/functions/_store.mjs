/**
 * Persistent drafts & opportunities storage backed by Netlify Blobs with static seed fallback.
 */
import { getStore } from "@netlify/blobs";
import { DRAFTS } from "./drafts_data.mjs";
import { OPPORTUNITIES } from "./opportunities_data.mjs";

const STORE_NAME = "frontierpilot";
const DRAFTS_KEY = "drafts_queue_v1";
const OPPS_KEY = "opportunities_v1";
const LEARNING_KEY = "learning_state_v1";
const LEARNINGS_KEY = "draft_learnings_v1";

let mockStore = null;
let memoryLearningState = null;

export function __setMockStore(store) {
  mockStore = store;
}

function getBlobStore() {
  return mockStore || getStore(STORE_NAME);
}

/**
 * Load all drafts from Netlify Blobs, seeding from drafts_data.mjs on first run.
 */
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
    console.warn("Netlify Blobs unavailable, using in-memory seed:", err?.message || err);
    return [...DRAFTS];
  }
}

export async function saveDrafts(drafts) {
  try {
    const store = getBlobStore();
    await store.setJSON(DRAFTS_KEY, drafts);
    return true;
  } catch (err) {
    console.error("Failed to save drafts to Netlify Blobs:", err?.message || err);
    return false;
  }
}

export async function getDraftById(draftId) {
  const drafts = await getDrafts();
  return drafts.find((d) => d.id === draftId) || null;
}

export async function prependDraft(draft) {
  const drafts = await getDrafts();
  drafts.unshift(draft);
  await saveDrafts(drafts);
  return draft;
}

export async function updateDraft(draftId, patch) {
  const drafts = await getDrafts();
  const idx = drafts.findIndex((d) => d.id === draftId);
  if (idx === -1) return null;

  const updated = {
    ...drafts[idx],
    ...patch,
    updated_at: new Date().toISOString(),
  };
  if (patch.content && patch.content !== drafts[idx].content) {
    updated.version = (Number(drafts[idx].version) || 1) + 1;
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

/**
 * Load all opportunities from Netlify Blobs, seeding from opportunities_data.mjs on first run.
 */
export async function getOpportunities() {
  try {
    const store = getBlobStore();
    const existing = await store.get(OPPS_KEY, { type: "json" });
    if (Array.isArray(existing) && existing.length > 0) {
      return existing;
    }
    const seeded = [...OPPORTUNITIES];
    await store.setJSON(OPPS_KEY, seeded);
    return seeded;
  } catch (err) {
    console.warn("Netlify Blobs unavailable for opportunities:", err?.message || err);
    return [...OPPORTUNITIES];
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

export async function addOpportunity(opp) {
  const opps = await getOpportunities();
  opps.unshift(opp);
  await saveOpportunities(opps);
  return opp;
}

export async function updateOpportunity(oppId, patch) {
  const opps = await getOpportunities();
  const idx = opps.findIndex((o) => o.id === oppId);
  if (idx === -1) return null;
  opps[idx] = { ...opps[idx], ...patch, updated_at: new Date().toISOString() };
  await saveOpportunities(opps);
  return opps[idx];
}

export async function deleteOpportunity(oppId) {
  const opps = await getOpportunities();
  const filtered = opps.filter((o) => o.id !== oppId);
  if (filtered.length === opps.length) return false;
  await saveOpportunities(filtered);
  return true;
}

/**
 * Record editorial learning signals (approved/rejected/edited) in Netlify Blobs.
 */
export async function recordDraftLearning(draft, outcome, actor = "Aryan") {
  try {
    const store = getBlobStore();
    const existing = (await store.get(LEARNINGS_KEY, { type: "json" })) || [];
    const entry = {
      draft_id: draft?.id || null,
      topic: draft?.topic || "",
      hook_formula: draft?.hook_formula || draft?.hookFormula || "",
      outcome,
      actor,
      char_count: draft?.char_count || draft?.content?.length || 0,
      recorded_at: new Date().toISOString(),
    };
    const next = [entry, ...(Array.isArray(existing) ? existing : [])].slice(0, 100);
    await store.setJSON(LEARNINGS_KEY, next);

    const hookKey = entry.hook_formula || "Standard Hook";
    const positive = outcome !== "rejected";
    const reward = outcome === "published" ? 1.0 : outcome === "rejected" ? 0 : positive ? 0.85 : 0;
    await recordLearningEvent("hook_formula", hookKey, positive ? outcome : "rejected", reward, {
      draft_id: entry.draft_id,
      topic: entry.topic,
      actor,
    }).catch(() => {});
    return entry;
  } catch (err) {
    console.warn("recordDraftLearning skipped:", err?.message || err);
    return null;
  }
}

/**
 * Self-learning engine state (Beta-bandit weights per domain/item) persisted in Netlify Blobs.
 */
function defaultLearningState() {
  const now = new Date().toISOString();
  return {
    version: 1,
    weights: {},
    events: [],
    external_profile: null,
    created_at: now,
    updated_at: now,
  };
}

function normalizeLearningState(raw) {
  const base = defaultLearningState();
  if (!raw || typeof raw !== "object") return base;
  return {
    ...base,
    ...raw,
    weights: raw.weights && typeof raw.weights === "object" ? raw.weights : {},
    events: Array.isArray(raw.events) ? raw.events : [],
    updated_at: raw.updated_at || base.updated_at,
  };
}

export async function getLearningState() {
  try {
    const store = getBlobStore();
    const existing = await store.get(LEARNING_KEY, { type: "json" });
    if (existing && typeof existing === "object") {
      return normalizeLearningState(existing);
    }
    const seeded = defaultLearningState();
    await store.setJSON(LEARNING_KEY, seeded);
    return seeded;
  } catch (err) {
    console.warn("Netlify Blobs unavailable for learning state, using in-memory:", err?.message || err);
    if (!memoryLearningState) memoryLearningState = defaultLearningState();
    return memoryLearningState;
  }
}

export async function saveLearningState(state) {
  const next = normalizeLearningState({ ...state, updated_at: new Date().toISOString() });
  try {
    const store = getBlobStore();
    await store.setJSON(LEARNING_KEY, next);
    return true;
  } catch (err) {
    console.error("Failed to save learning state:", err?.message || err);
    memoryLearningState = next;
    return false;
  }
}

const POSITIVE_OUTCOMES = new Set(["approved", "published", "scheduled", "edited", "edited_approved"]);

function isPositiveOutcome(outcome) {
  return POSITIVE_OUTCOMES.has(String(outcome || "").toLowerCase());
}

function posteriorMean(w) {
  const alpha = Number(w?.alpha ?? 1) || 1;
  const beta = Number(w?.beta ?? 1) || 1;
  return alpha / Math.max(1e-6, alpha + beta);
}

export async function recordLearningEvent(domain, itemKey, outcome, reward = 0.85, metadata = {}) {
  const state = await getLearningState();
  const dom = String(domain || "hook_formula");
  const key = String(itemKey || "Standard Hook");
  const rw = Math.min(1, Math.max(0, Number(reward) || 0));

  if (!state.weights[dom] || typeof state.weights[dom] !== "object") state.weights[dom] = {};
  const w = state.weights[dom][key] || { alpha: 1, beta: 1, pulls: 0, total_reward: 0 };
  if (isPositiveOutcome(outcome)) {
    w.alpha = (Number(w.alpha) || 1) + rw;
  } else {
    w.beta = (Number(w.beta) || 1) + Math.max(0, 1 - rw);
  }
  w.pulls = (Number(w.pulls) || 0) + 1;
  w.total_reward = (Number(w.total_reward) || 0) + rw;
  state.weights[dom][key] = w;

  const event = {
    domain: dom,
    item_key: key,
    outcome: String(outcome || "approved"),
    reward: rw,
    metadata: metadata && typeof metadata === "object" ? metadata : {},
    recorded_at: new Date().toISOString(),
  };
  state.events = [event, ...state.events].slice(0, 200);
  state.updated_at = event.recorded_at;
  await saveLearningState(state);
  return state;
}

export async function computeLearningInsights() {
  const state = await getLearningState();
  const events = Array.isArray(state.events) ? state.events : [];
  const rejections = events.filter((e) => String(e.outcome).toLowerCase() === "rejected").length;
  const approvals = events.filter((e) => isPositiveOutcome(e.outcome)).length;

  const domains = {};
  for (const [dom, items] of Object.entries(state.weights || {})) {
    domains[dom] = Object.entries(items || {})
      .map(([item_key, w]) => ({
        item_key,
        alpha: Number(w.alpha) || 1,
        beta: Number(w.beta) || 1,
        pulls: Number(w.pulls) || 0,
        total_reward: Number(w.total_reward) || 0,
        win_rate: posteriorMean(w),
      }))
      .sort((a, b) => b.win_rate - a.win_rate || b.pulls - a.pulls);
  }

  const hookDomain = domains.hook_formula || [];
  const topHook = hookDomain.find((h) => h.pulls > 0) || hookDomain[0] || null;
  const worstHook = [...hookDomain].reverse().find((h) => h.pulls > 0) || null;

  return {
    summary: {
      total_events: events.length,
      approvals_count: approvals,
      rejections_count: rejections,
      approval_rate: events.length ? approvals / events.length : null,
      domains_tracked: Object.keys(domains).length,
      top_hook_formula: topHook ? topHook.item_key : null,
    },
    domains,
    top_hooks: hookDomain.slice(0, 3),
    avoid_hooks: worstHook && worstHook.pulls > 0 ? [worstHook.item_key] : [],
    external_profile: state.external_profile || null,
    updated_at: state.updated_at,
    generated_at: new Date().toISOString(),
  };
}

/**
 * Turn learned state into a prompt-injection guidance string for Gemini generation.
 */
export function buildLearnedGuidanceFromState(state) {
  const weights = state?.weights?.hook_formula || {};
  const ranked = Object.entries(weights)
    .map(([key, w]) => ({ key, pulls: Number(w?.pulls) || 0, win: posteriorMean(w) }))
    .filter((h) => h.pulls > 0)
    .sort((a, b) => b.win - a.win || b.pulls - a.pulls);
  if (!ranked.length) return "";

  const top = ranked.slice(0, 3).map((h) => `${h.key} (win rate ${h.win.toFixed(2)})`);
  const avoid = ranked.slice(-2).filter((h) => h.win < 0.5).map((h) => h.key);
  const lines = [
    `Learned editorial guidance from ${ranked.reduce((s, h) => s + h.pulls, 0)} outcomes: prefer hook formulas like ${top.join(", ")}.`,
  ];
  if (avoid.length) lines.push(`Deprioritize hooks that underperformed: ${avoid.join(", ")}.`);
  const profile = state?.external_profile;
  if (profile && typeof profile === "object" && Object.keys(profile).length) {
    lines.push(`External voice profile synced: ${JSON.stringify(profile).slice(0, 300)}`);
  }
  return lines.join("\n");
}

/**
 * Pick a daily topic that has not been drafted recently, rotating deterministically by day.
 */
export function selectTopicFromLearning(topics, state, drafts) {
  const list = Array.isArray(topics) && topics.length ? topics : ["General Thought Leadership"];
  const recent = new Set(
    (Array.isArray(drafts) ? drafts.slice(0, 10) : [])
      .map((d) => String(d?.topic || "").trim().toLowerCase())
      .filter(Boolean)
  );
  const fresh = list.filter((t) => !recent.has(String(t).trim().toLowerCase()));
  const pool = fresh.length ? fresh : list;
  const dayIndex = Math.floor(Date.now() / 86400000);
  return pool[dayIndex % pool.length];
}
