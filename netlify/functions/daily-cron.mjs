/**
 * Netlify Scheduled Function: Daily Autonomous LinkedIn Draft & Slack Dispatch.
 * Runs at 04:00 UTC (09:30 AM IST) every day, even when the MacBook is off.
 */
import { prependDraft } from "./_store.mjs";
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
  const dayIndex = Math.floor(Date.now() / (24 * 60 * 60 * 1000)) % DAILY_TOPICS.length;
  const topic = DAILY_TOPICS[dayIndex];
  const siteUrl = getSiteUrl();
  const slot = getDefaultScheduleSlot();

  const content = await generatePostWithGemini(topic);
  const draft = {
    id: `draft_${Date.now()}`,
    topic,
    hookFormula: "Direct Contrast",
    hook_formula: "Direct Contrast",
    angle: "Scheduled Daily Edge Generation",
    content,
    status: "pending_approval",
    scheduled_time: slot,
    scheduledTime: slot,
    createdAt: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    characterCount: content.length,
    char_count: content.length,
  };

  await prependDraft(draft);

  const blocks = buildSlackApprovalBlocks(draft, siteUrl);
  const slackRes = await sendSlackMessage(
    `☀️ *Daily FrontierPilot Draft Ready:* ${topic}`,
    blocks
  );

  console.log("Daily cron completed:", {
    draftId: draft.id,
    topic,
    slackSent: slackRes.success,
  });
};

export const config = {
  schedule: "0 4 * * *",
};
