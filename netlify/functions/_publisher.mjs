/**
 * Shared LinkedIn / Publora publisher, Gemini generator, and Slack Block Kit helpers
 * for Netlify Serverless Functions.
 */
import crypto from "node:crypto";
import {
  buildLearnedGuidanceFromState,
  getDraftById,
  getLearningState,
  recordDraftLearning,
  updateDraft,
} from "./_store.mjs";

const PUBLORA_BASE = "https://api.publora.com/api/v1";
const LINKEDIN_UGC_URL = "https://api.linkedin.com/v2/ugcPosts";

const CANDIDATE_GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
];

export function getEnv(name) {
  return (
    process.env[name] ||
    (typeof Netlify !== "undefined" ? Netlify.env?.get(name) : undefined) ||
    ""
  ).trim();
}

function getAuthSecret() {
  return getEnv("FRONTIER_MASTER_PIN") || getEnv("HERMES_API_KEY") || "";
}

function safeEqual(aStr, bStr) {
  if (!aStr || !bStr) return false;
  const a = Buffer.from(aStr, "utf8");
  const b = Buffer.from(bStr, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyApiAuth(req) {
  if (getEnv("FRONTIER_AUTH_DISABLED").toLowerCase() === "true") {
    return true;
  }

  const expected = getAuthSecret();
  const hermesKey = getEnv("HERMES_API_KEY");
  const masterPin = getEnv("FRONTIER_MASTER_PIN");
  if (!expected && !hermesKey && !masterPin) return false;

  const authHeader = req.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (safeEqual(token, expected) || safeEqual(token, hermesKey) || safeEqual(token, masterPin)) {
      return true;
    }
  }

  const headerKey = req.headers.get("x-api-key") || req.headers.get("x-hermes-key") || "";
  if (headerKey && (safeEqual(headerKey, hermesKey) || safeEqual(headerKey, expected) || safeEqual(headerKey, masterPin))) {
    return true;
  }

  return false;
}

export function signTapAction(draftId, action) {
  const secret = getEnv("SLACK_SIGNING_SECRET") || getAuthSecret();
  if (!secret) return "";
  return crypto
    .createHmac("sha256", secret)
    .update(`${action}:${draftId}`)
    .digest("hex")
    .slice(0, 32);
}

export function verifyTapSignature(draftId, action, sig) {
  const expected = signTapAction(draftId, action);
  return safeEqual(expected, sig);
}

export function getSiteUrl(reqUrl) {
  const configured = getEnv("STUDIO_URL") || getEnv("URL");
  if (configured) return configured.replace(/\/+$/, "");
  if (reqUrl) {
    try {
      return new URL(reqUrl).origin;
    } catch (_) {}
  }
  return "https://frontierpilot-studio.netlify.app";
}

export function getDefaultScheduleSlot() {
  const now = new Date();
  const target = new Date(now);
  target.setUTCHours(4, 30, 0, 0); // 10:00 AM IST = 04:30 UTC
  if (now >= target) {
    target.setTime(now.getTime() + 5 * 60 * 1000);
  }
  return target.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function scrubVoiceBlacklist(text) {
  if (!text) return "";
  const replacements = [
    [/\butilize\b/gi, "use"],
    [/\butilizes\b/gi, "uses"],
    [/\butilizing\b/gi, "using"],
    [/\bleverage\b/gi, "use"],
    [/\bleverages\b/gi, "uses"],
    [/\bleveraging\b/gi, "using"],
    [/\bseamless\b/gi, "frictionless"],
    [/\bseamlessly\b/gi, "smoothly"],
    [/\bdelve\b/gi, "dig"],
    [/\bdelving\b/gi, "digging"],
    [/\bstreamline\b/gi, "simplify"],
    [/\bstreamlined\b/gi, "simplified"],
    [/\blandscape\b/gi, "market"],
    [/\becosystem\b/gi, "stack"],
    [/\bparadigm\b/gi, "model"],
    [/\brobust\b/gi, "resilient"],
    [/\bfacilitate\b/gi, "support"],
    [/\bunlock\b/gi, "open up"],
    [/\bharness\b/gi, "use"],
    [/\bfoster\b/gi, "build"],
    [/\bcultivate\b/gi, "grow"],
    [/\bfundamentally\b/gi, "at its core"],
    [/\bessentially\b/gi, "in practice"],
    [/\bultimately\b/gi, "in the end"],
    [/\bgame-changer\b/gi, "turning point"],
    [/\bdeep dive\b/gi, "detailed breakdown"],
  ];
  let out = String(text);
  for (const [pat, rep] of replacements) {
    out = out.replace(pat, rep);
  }
  const parts = out.split("—");
  if (parts.length > 2) {
    out = parts[0] + "—" + parts.slice(1).map((p) => p.trim()).join(", ");
  }
  return out.trim();
}

async function publishViaLinkedInOfficial(content) {
  const token = getEnv("LINKEDIN_ACCESS_TOKEN");
  if (!token) {
    return { attempted: false, success: false };
  }

  let author = "";
  try {
    const meResp = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (meResp.ok) {
      const me = await meResp.json();
      if (me?.sub) author = `urn:li:person:${me.sub}`;
    }
  } catch (_) {}

  if (!author) {
    author = getEnv("LINKEDIN_AUTHOR_URN");
  }
  if (!author) {
    return { attempted: false, success: false };
  }

  const resp = await fetch(LINKEDIN_UGC_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Restli-Protocol-Version": "2.0.0",
    },
    body: JSON.stringify({
      author,
      lifecycleState: "PUBLISHED",
      specificContent: {
        "com.linkedin.ugc.ShareContent": {
          shareCommentary: { text: content },
          shareMediaCategory: "NONE",
        },
      },
      visibility: {
        "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC",
      },
    }),
  });

  const data = await resp.json().catch(() => ({}));
  if (resp.ok) {
    return {
      attempted: true,
      success: true,
      backend: "official_linkedin",
      id: data.id || resp.headers.get("x-restli-id") || "linkedin_post",
    };
  }
  return {
    attempted: true,
    success: false,
    backend: "official_linkedin",
    error: data.message || `LinkedIn HTTP ${resp.status}`,
  };
}

async function resolvePubloraPlatformId(apiKey) {
  const explicit = getEnv("PUBLORA_PLATFORM_ID") || getEnv("LINKEDIN_PLATFORM_ID");
  if (explicit) return explicit;

  const resp = await fetch(`${PUBLORA_BASE}/platform-connections`, {
    headers: { "x-publora-key": apiKey, "Content-Type": "application/json" },
  });
  if (!resp.ok) return "";
  const payload = await resp.json().catch(() => ({}));
  const rows = payload.connections || payload.data || payload;
  if (!Array.isArray(rows)) return "";
  const linkedin = rows
    .map((c) => c?.platformId)
    .filter((id) => typeof id === "string" && id.startsWith("linkedin-"));
  return linkedin.length === 1 ? linkedin[0] : linkedin[0] || "";
}

async function publishViaPublora(content, scheduledTime, mediaUrls) {
  const apiKey = getEnv("PUBLORA_API_KEY");
  if (!apiKey) {
    return { attempted: false, success: false, error: "PUBLORA_API_KEY not set" };
  }

  const platformId = await resolvePubloraPlatformId(apiKey);
  if (!platformId) {
    return {
      attempted: true,
      success: false,
      backend: "publora",
      error: "No LinkedIn platformId found in Publora",
    };
  }

  const payload = {
    content,
    platforms: [platformId],
  };
  if (scheduledTime) payload.scheduledTime = scheduledTime;
  if (Array.isArray(mediaUrls) && mediaUrls.length > 0) payload.mediaUrls = mediaUrls;

  const resp = await fetch(`${PUBLORA_BASE}/create-post`, {
    method: "POST",
    headers: {
      "x-publora-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (resp.ok) {
    return {
      attempted: true,
      success: true,
      backend: "publora",
      id: data.postGroupId || data.id || "publora_scheduled",
      scheduledTime,
    };
  }
  return {
    attempted: true,
    success: false,
    backend: "publora",
    error: data.message || data.error || `Publora HTTP ${resp.status}`,
  };
}

/**
 * Publish a draft via Direct LinkedIn API (primary). Only falls back to Publora
 * if Direct LinkedIn credentials are not configured.
 */
export async function publishDraft(draft, scheduledTime) {
  const official = await publishViaLinkedInOfficial(draft.content || "");
  if (official.attempted) return official;

  const publora = await publishViaPublora(
    draft.content || "",
    scheduledTime || draft.scheduled_time || getDefaultScheduleSlot(),
    draft.media_urls
  );
  if (publora.success) return publora;

  return {
    success: false,
    error: publora.error || "No LinkedIn or Publora credentials configured",
  };
}

export function buildSlackApprovalBlocks(draft, siteUrl) {
  const baseUrl = siteUrl || getSiteUrl();
  const draftId = draft.id;
  const topic = draft.topic || "LinkedIn Post";
  const hook = draft.hook_formula || draft.hookFormula || "Proven Hook";
  const content = draft.content || "";
  const charCount = draft.char_count || content.length;
  const status = draft.status || "pending_approval";
  const slot = draft.scheduled_time || getDefaultScheduleSlot();

  let statusText = "🟡 *Ready for Review & Approval*";
  if (status === "published") statusText = "✅ *Published to LinkedIn*";
  else if (status === "scheduled") statusText = "✅ *Approved & Scheduled via Publora*";
  else if (status === "rejected") statusText = "❌ *Draft Rejected*";

  const blocks = [
    {
      type: "header",
      text: { type: "plain_text", text: `LinkedIn Draft: ${topic.slice(0, 120)}`, emoji: true },
    },
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: `${statusText}\n*Hook Formula:* \`${hook}\`\n*Length:* ${charCount} chars\n*Suggested Slot:* \`${slot}\``,
      },
    },
    { type: "divider" },
    {
      type: "section",
      text: { type: "mrkdwn", text: `\`\`\`${content.slice(0, 2850)}\`\`\`` },
    },
  ];

  if (status === "pending_approval") {
    blocks.push({
      type: "actions",
      block_id: `actions_${draftId}`,
      elements: [
        {
          type: "button",
          text: { type: "plain_text", text: "💼 FrontierPilot", emoji: true },
          url: `${baseUrl}/frontierpilot`,
          action_id: "open_frontierpilot",
        },
        {
          type: "button",
          text: { type: "plain_text", text: "✅ Approve & Schedule", emoji: true },
          style: "primary",
          value: `approve:${draftId}`,
          url: `${baseUrl}/api/drafts/${draftId}/approve-tap?sig=${signTapAction(draftId, "approve")}`,
          action_id: "approve_draft",
        },
        {
          type: "button",
          text: { type: "plain_text", text: "❌ Reject", emoji: true },
          style: "danger",
          value: `reject:${draftId}`,
          url: `${baseUrl}/api/drafts/${draftId}/reject-tap?sig=${signTapAction(draftId, "reject")}`,
          action_id: "reject_draft",
        },
      ],
    });
  }

  return blocks;
}

export async function sendSlackMessage(text, blocks) {
  const webhookUrl = getEnv("SLACK_WEBHOOK_URL");
  if (!webhookUrl) return { success: false, error: "SLACK_WEBHOOK_URL missing" };

  const body = blocks ? { text, blocks } : { text };
  const resp = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { success: resp.ok, status: resp.status };
}

/**
 * Approve a draft, publish/schedule it, persist to Blobs, record learning outcome, and notify Slack.
 */
export async function approveAndPublishDraft(draftId, actor = "Aryan", scheduledTime = null, siteUrl = null) {
  const draft = await getDraftById(draftId);
  if (!draft) {
    return { success: false, error: `Draft ${draftId} not found` };
  }
  if (draft.status === "published" || draft.status === "scheduled") {
    return {
      success: false,
      error: `Draft '${draft.topic}' is already ${draft.status}. Double-posting prevented.`,
      draft,
      blocks: buildSlackApprovalBlocks(draft, siteUrl),
    };
  }

  const slot = scheduledTime || draft.scheduled_time || getDefaultScheduleSlot();
  const pubRes = await publishDraft(draft, slot);

  const newStatus = pubRes.success
    ? pubRes.backend === "official_linkedin"
      ? "published"
      : "scheduled"
    : "approved";

  const updated = await updateDraft(draftId, {
    status: newStatus,
    approved_by: actor,
    approved_at: new Date().toISOString(),
    scheduled_time: slot,
    scheduledTime: slot,
    publora_id: pubRes.id || null,
    publish_error: pubRes.success ? null : pubRes.error || null,
    published_at: newStatus === "published" ? new Date().toISOString() : null,
  });

  const outcome = newStatus === "published" ? "published" : (draft.version > 1 ? "edited_approved" : "approved");
  await recordDraftLearning(updated || draft, outcome, actor).catch(() => {});

  const msg = pubRes.success
    ? `🚀 *[FrontierPilot Cloud]* ${newStatus === "published" ? "Published live" : "Scheduled"} via *${pubRes.backend}* (\`${pubRes.id}\`) by ${actor}: *${draft.topic}*`
    : `⚠️ *[FrontierPilot Cloud]* Draft approved by ${actor}, but publishing failed (${pubRes.error}): *${draft.topic}*`;

  await sendSlackMessage(msg).catch(() => {});

  return {
    success: pubRes.success,
    status: newStatus,
    backend: pubRes.backend || null,
    publora_id: pubRes.id || null,
    error: pubRes.error || null,
    draft: updated,
    blocks: buildSlackApprovalBlocks(updated, siteUrl),
  };
}

export async function rejectDraft(draftId, actor = "Aryan", siteUrl = null) {
  const updated = await updateDraft(draftId, {
    status: "rejected",
    rejected_by: actor,
  });
  if (!updated) return { success: false, error: `Draft ${draftId} not found` };
  await recordDraftLearning(updated, "rejected", actor).catch(() => {});
  return {
    success: true,
    draft: updated,
    blocks: buildSlackApprovalBlocks(updated, siteUrl),
  };
}

/**
 * Call Gemini with candidate model failover and return raw trimmed text (or empty string).
 */
export async function callGeminiRaw(prompt) {
  const apiKey = getEnv("GEMINI_API_KEY");
  if (!apiKey) return "";
  const envModel = getEnv("GEMINI_MODEL");
  const models = [envModel, ...CANDIDATE_GEMINI_MODELS].filter(Boolean);

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
          }),
        }
      );
      if (res.ok) {
        const data = await res.json();
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text) return text;
      }
    } catch (err) {
      console.error(`Gemini ${model} error:`, err?.message || err);
    }
  }
  return "";
}

export async function generatePostWithGemini(topic, options = {}) {
  const apiKey = getEnv("GEMINI_API_KEY");
  const envModel = getEnv("GEMINI_MODEL");
  const models = [envModel, ...CANDIDATE_GEMINI_MODELS].filter(Boolean);
  let content = "";

  let learnedGuidance = "";
  try {
    const state = await getLearningState();
    learnedGuidance = buildLearnedGuidanceFromState(state);
  } catch (_) {}

  const extra = [
    options.hookFormula ? `Hook formula preference: ${options.hookFormula}.` : "",
    options.style ? `Style: ${options.style}.` : "",
    options.instructions ? `Context: ${options.instructions}` : "",
    learnedGuidance,
  ]
    .filter(Boolean)
    .join("\n");

  if (apiKey) {
    for (const model of models) {
      try {
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text:
                        `Write an authentic founder/engineer LinkedIn post about: "${topic}". ` +
                        `Rules: 1-2 sentence punchy paragraphs, max 1 em-dash, no corporate buzzwords ` +
                        `(no leverage, utilize, seamless, delve, landscape, paradigm, robust, streamline), optimal length 900-1300 characters.` +
                        (extra ? `\n\n${extra}` : ""),
                    },
                  ],
                },
              ],
            }),
          }
        );
        if (res.ok) {
          const data = await res.json();
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) {
            content = scrubVoiceBlacklist(text);
            break;
          }
        }
      } catch (err) {
        console.error(`Gemini ${model} error:`, err?.message || err);
      }
    }
  }

  if (!content) {
    content = scrubVoiceBlacklist(
      `Most teams treat AI agents as fancy autocomplete.\n\n` +
        `The real shift is delegating entire operational loops: automated tests, serverless edge deployments, and 1-tap Slack approval gateways.\n\n` +
        `When your pipeline runs 24/7 in the cloud, you stop babysitting local servers and focus on system architecture.\n\n` +
        `How are you automating your daily engineering feedback loops?`
    );
  }

  return content;
}
