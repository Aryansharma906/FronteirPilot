/**
 * Netlify Scheduled Function: Daily Autonomous LinkedIn Draft & Slack Dispatch.
 * Uses SelfLearningEngine state in Netlify Blobs to select non-repeating topics
 * and inject learned editorial calibrations into Gemini generation.
 */
import { getDrafts, getLearningState, prependDraft, selectTopicFromLearning } from "./_store.mjs";
import {
  buildSlackApprovalBlocks,
  generatePostWithGemini,
  getDefaultScheduleSlot,
  getSiteUrl,
  sendSlackMessage,
} from "./_publisher.mjs";

const DAILY_TOPICS = [
  "Why deterministic state machines beat prompt-only guardrails in production AI",
  "Designing zero-leak CI/CD gates and atomic persistence for solo-founder systems",
  "Latency vs safety trade-offs in multi-model LLM inference cascades",
  "How 1-tap human-in-the-loop Slack workflows replace manual content ops",
  "Unit economics of running autonomous career & publishing agents on serverless edge",
  "Building resilient fallback chains when primary LLM APIs rate-limit (429/503)",
  "Why small engineering teams with automated telemetry ship faster than 50-person agencies",
];

export default async () => {
  const [state, drafts] = await Promise.all([getLearningState(), getDrafts()]);
  const topic = selectTopicFromLearning(DAILY_TOPICS, state, drafts);
  const siteUrl = getSiteUrl();
  const slot = getDefaultScheduleSlot();

  // Select top-learned hook formula if available
  const hooks = Object.entries(state?.weights?.hook_formula || {})
    .map(([k, w]) => ({ key: k, win: w.alpha / Math.max(1e-6, w.alpha + w.beta) }))
    .sort((a, b) => b.win - a.win);
  const hookFormula = hooks[0]?.key || "Direct Contrast";

  const avoidOpenings = drafts.slice(0, 5).map((d) => String(d.content || "").split("\n")[0]).filter(Boolean);
  const content = await generatePostWithGemini(topic, { hookFormula, avoidOpenings });
  const nowIso = new Date().toISOString();
  const draft = {
    id: `draft_${Date.now()}`,
    topic,
    hookFormula,
    hook_formula: hookFormula,
    angle: "Self-Learning Scheduled Daily Edge Generation",
    content,
    status: "pending_approval",
    version: 1,
    scheduled_time: slot,
    scheduledTime: slot,
    createdAt: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
    characterCount: content.length,
    char_count: content.length,
  };

  await prependDraft(draft);

  const blocks = buildSlackApprovalBlocks(draft, siteUrl);
  const slackRes = await sendSlackMessage(`☀️ *Daily FrontierPilot Draft Ready:* ${topic}`, blocks);

  console.log("Daily cron completed:", {
    draftId: draft.id,
    topic,
    hookFormula,
    slackSent: slackRes.success,
  });
};

export const config = {
  schedule: "0 */6 * * *",
};
