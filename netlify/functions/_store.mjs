/**
 * Persistent drafts & opportunities storage backed by Netlify Blobs with static seed fallback.
 */
import { getStore } from "@netlify/blobs";
import { DRAFTS } from "./drafts_data.mjs";
import { OPPORTUNITIES } from "./opportunities_data.mjs";

const STORE_NAME = "frontierpilot";
const DRAFTS_KEY = "drafts_queue_v1";
const OPPS_KEY = "opportunities_v1";

function getBlobStore() {
  return getStore(STORE_NAME);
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
    const key = "draft_learnings_v1";
    const existing = (await store.get(key, { type: "json" })) || [];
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
    await store.setJSON(key, next);
    return entry;
  } catch (err) {
    console.warn("recordDraftLearning skipped:", err?.message || err);
    return null;
  }
}
