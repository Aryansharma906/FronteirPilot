/**
 * Persistent draft storage backed by Netlify Blobs with static seed fallback.
 */
import { getStore } from "@netlify/blobs";
import { DRAFTS } from "./drafts_data.mjs";

const STORE_NAME = "frontierpilot";
const DRAFTS_KEY = "drafts_queue_v1";

function getDraftsStore() {
  return getStore(STORE_NAME);
}

/**
 * Load all drafts from Netlify Blobs, seeding from drafts_data.mjs on first run.
 */
export async function getDrafts() {
  try {
    const store = getDraftsStore();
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

/**
 * Persist the full drafts array to Netlify Blobs.
 */
export async function saveDrafts(drafts) {
  try {
    const store = getDraftsStore();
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
