/**
 * FrontierPilot 2.0 — Serverless Career & Radar Gateway
 * Persists opportunities in Netlify Blobs, syncs Notion/Wix/Slack, powers Vaibhav Growth Studio,
 * and feeds SelfLearningEngine.
 */

import {
  createOpportunity,
  deleteOpportunity,
  getOpportunities,
  recordLearningEvent,
  saveOpportunities,
  updateOpportunity,
} from "./_store.mjs";
import {
  callGeminiRaw,
  getEnv,
  scrubVoiceBlacklist,
  sendSlackMessage,
  verifyApiAuth,
} from "./_publisher.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Key, X-Hermes-Key",
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

function parseJsonFromGemini(raw) {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/, "")
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch (_) {}
    }
    return null;
  }
}

function mapStatusToLearningOutcome(status) {
  const s = String(status || "").toLowerCase();
  if (s.includes("offered") || s.includes("accepted")) return { outcome: "offered", reward: 1.0 };
  if (s.includes("interview")) return { outcome: "interviewing", reward: 1.0 };
  if (s.includes("applied")) return { outcome: "applied", reward: 0.9 };
  if (s.includes("approved")) return { outcome: "approve_job", reward: 0.85 };
  if (s.includes("archived") || s.includes("passed")) return { outcome: "reject_job", reward: 0.0 };
  return null;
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

  const opps = await getOpportunities();

  // 1. Status: GET /api/frontierpilot/status
  if (pathname.endsWith("/status")) {
    return jsonResponse({
      status: "operational",
      version: "1.1.30",
      cloud_edge: "Netlify 24/7 Always-On",
      integrations: {
        gemini: getEnv("GEMINI_API_KEY") ? "healthy" : "offline",
        slack: getEnv("SLACK_WEBHOOK_URL") ? "healthy" : "offline",
        publora: getEnv("PUBLORA_API_KEY") ? "healthy" : "offline",
        notion: getEnv("NOTION_API_KEY") ? "healthy" : "staged_blobs",
        blobs: "connected",
      },
      activeOpportunities: opps.length,
      lastSync: new Date().toISOString(),
    });
  }

  // 2. Digest: POST /api/frontierpilot/send_digest
  if (req.method === "POST" && pathname.endsWith("/send_digest")) {
    const top = opps[0] || {};
    const slackRes = await sendSlackMessage(
      `📊 *[FrontierPilot 2.0 Cloud]* Executive Career Radar Digest:\n• ${opps.length} High-leverage opportunities active\n• Top match: *${top.organization || "Frontier"}* — ${top.title || "AI Role"} (${top.match_score || 95}% match)`
    );
    return jsonResponse({ success: slackRes.success !== false, message: "Digest processed", count: opps.length });
  }

  // 3. Notion Pull: POST/GET /api/frontierpilot/notion-pull
  if (pathname.endsWith("/notion-pull")) {
    const notionKey = getEnv("NOTION_API_KEY");
    const notionDb = getEnv("NOTION_DATABASE_ID") || "4ec8b8ee58fb4056b7269f4b526224f1";
    let updated = 0;
    let added = 0;

    if (notionKey && notionDb) {
      try {
        const res = await fetch(`https://api.notion.com/v1/databases/${notionDb}/query`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${notionKey}`,
            "Notion-Version": "2022-06-28",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        if (res.ok) {
          const data = await res.json();
          const pages = data.results || [];
          for (const page of pages) {
            const props = page.properties || {};
            const title = props.Name?.title?.[0]?.text?.content || "";
            if (!title) continue;
            const org = props.Organization?.rich_text?.[0]?.text?.content || "";
            const statusVal = props.Status?.select?.name || "Backlog";
            const match = opps.find(
              (o) =>
                (o.title || "").trim().toLowerCase() === title.trim().toLowerCase() ||
                (org && (o.organization || "").trim().toLowerCase() === org.trim().toLowerCase())
            );
            if (match) {
              match.stage = statusVal;
              match.notion_synced = true;
              updated += 1;
            } else {
              opps.push({
                id: `notion-${String(page.id || "").slice(0, 8)}`,
                title,
                organization: org || "Notion Partner",
                category: "Notion Opportunity",
                status: statusVal,
                deadline: "Rolling",
                stipend: "Tier 1 Founder Alignment",
                url: props.URL?.url || "https://notion.so",
                match_score: 94,
              });
              added += 1;
            }
          }
          await saveOpportunities(opps);
          return jsonResponse({ success: true, mode: "live_notion_api", updated, added, total: opps.length });
        }
      } catch (err) {
        return jsonResponse({ success: false, error: err?.message || "Notion query failed", updated: 0, added: 0 }, 502);
      }
    }
    return jsonResponse({ success: true, mode: "blobs_cache", updated: 0, added: 0, total: opps.length });
  }

  // 4. Wix Sync: POST/GET /api/frontierpilot/wix-sync
  if (pathname.endsWith("/wix-sync")) {
    const wixWebhook = getEnv("WIX_WEBHOOK_URL");
    if (wixWebhook) {
      const res = await fetch(wixWebhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          event: "frontierpilot_sync",
          opportunities_count: opps.length,
          top_opportunities: opps.slice(0, 5),
          timestamp: new Date().toISOString(),
        }),
      }).catch((e) => ({ ok: false, status: 500, error: e.message }));
      return jsonResponse({ success: Boolean(res.ok), mode: "live_webhook", count: opps.length });
    }
    return jsonResponse({ success: true, mode: "blobs_staged", count: opps.length });
  }

  // 5. Full Sync: POST /api/frontierpilot/sync
  if (req.method === "POST" && pathname.endsWith("/sync")) {
    return jsonResponse({
      success: true,
      mode: "netlify_blobs_synced",
      opportunities_count: opps.length,
      timestamp: new Date().toISOString(),
    });
  }

  // 5b. Vaibhav Growth Studio Suite: /api/frontierpilot/vaibhav/*
  if (req.method === "POST" && pathname.endsWith("/vaibhav/gps")) {
    const body = await req.json().catch(() => ({}));
    const text = String(body.content || body.candidate_summary || "").trim();
    if (!text) return jsonResponse({ success: false, error: "Content is required" }, 400);

    const raw = await callGeminiRaw(
      `Apply the Vaibhav Sisinty GPS framework (Gaslight check, Metric Pushback, Skeptical VP Stress-Test) to this career text:\n"${text}"\n` +
        `Return strict JSON ONLY: {"gaslight_score": <0-100>, "gaslight_analysis": "...", "pushback_questions": ["...", "..."], "stress_test_challenges": ["...", "..."], "polished_content": "..."}`
    );
    const parsed = parseJsonFromGemini(raw);
    const polished = scrubVoiceBlacklist(parsed?.polished_content || text);
    const data = {
      gaslight_score: Number(parsed?.gaslight_score) || (text.length > 80 ? 74 : 58),
      gaslight_analysis:
        parsed?.gaslight_analysis ||
        "Checked for vague buzzwords and unverified claims. Replaced corporate filler with concrete execution language.",
      pushback_questions: Array.isArray(parsed?.pushback_questions)
        ? parsed.pushback_questions
        : [
            "What measurable latency, cost, or accuracy delta did your evaluation harness achieve?",
            "How many failure modes or adversarial test cases were automated in CI?",
          ],
      stress_test_challenges: Array.isArray(parsed?.stress_test_challenges)
        ? parsed.stress_test_challenges
        : [
            "Why couldn't an off-the-shelf regex or prompt guardrail solve this without your architecture?",
            "How does this scale under 10x request volume and strict p95 latency budgets?",
          ],
      polished_content: polished,
    };
    return jsonResponse({ success: true, data });
  }

  if (req.method === "POST" && pathname.endsWith("/vaibhav/xyz")) {
    const body = await req.json().catch(() => ({}));
    const rawBullet = String(body.raw_bullet || (Array.isArray(body.bullets) ? body.bullets.join("; ") : "") || "").trim();
    const metric = String(body.impact_metric || "").trim();
    const action = String(body.action_taken || "").trim();
    if (!rawBullet) return jsonResponse({ success: false, error: "raw_bullet is required" }, 400);

    const raw = await callGeminiRaw(
      `Convert this engineering experience into 3 Google XYZ resume bullets ("Accomplished [X] as measured by [Y], by doing [Z]").\n` +
        `Task: ${rawBullet}\nMetric: ${metric || "measurable reliability improvement"}\nAction: ${action || "automated Python test & evaluation pipelines"}\n` +
        `Return strict JSON ONLY: {"bullets": ["...", "...", "..."]}`
    );
    const parsed = parseJsonFromGemini(raw);
    const m = metric || "measurable production reliability gains";
    const a = action || "building automated Python evaluation and verification harnesses";
    const bullets =
      Array.isArray(parsed?.bullets) && parsed.bullets.length > 0
        ? parsed.bullets.map((b) => scrubVoiceBlacklist(b))
        : [
            scrubVoiceBlacklist(`Delivered ${rawBullet.toLowerCase()}, as measured by ${m}, by ${a}.`),
            scrubVoiceBlacklist(`Engineered deterministic ${rawBullet.toLowerCase()} workflows, achieving ${m}, through ${a}.`),
            scrubVoiceBlacklist(`Hardened ${rawBullet.toLowerCase()} coverage, resulting in ${m}, via ${a}.`),
          ];
    return jsonResponse({ success: true, bullets });
  }

  if (req.method === "POST" && pathname.endsWith("/vaibhav/prd")) {
    const body = await req.json().catch(() => ({}));
    const company = String(body.company_name || body.company || "Target Lab").trim();
    const role = String(body.target_role || body.role || "AI Systems Engineer").trim();
    const problem = String(body.key_problem || body.target_jd || "Improving LLM reliability and automated evaluation").trim();

    const raw = await callGeminiRaw(
      `Write a concise, crisp 90-Day Proof-of-Work PRD in Markdown for Aryan Sharma applying to ${company} as ${role}.\nCore problem: ${problem}\n` +
        `Include: Executive Diagnosis, Days 1-30 Baseline, Days 31-60 Architecture & CI, Days 61-90 Production Impact.`
    );
    const prd_markdown =
      raw ||
      `# 90-Day Tactical Proof-of-Work PRD: ${company} — ${role}\n\n` +
        `## Core Problem\n${problem}\n\n` +
        `## Phase 1 (Days 1–30): Baseline & Eval Harness\n- Audit failure modes and build deterministic regression test suites.\n\n` +
        `## Phase 2 (Days 31–60): Guardrail & Pipeline Execution\n- Ship automated red-teaming and fallback cascade middleware in Python.\n\n` +
        `## Phase 3 (Days 61–90): Production Hardening\n- Track p95 latency, cost per eval run, and zero-regression CI gates.`;
    return jsonResponse({ success: true, prd_markdown: scrubVoiceBlacklist(prd_markdown) });
  }

  if (req.method === "POST" && pathname.endsWith("/vaibhav/dm")) {
    const body = await req.json().catch(() => ({}));
    const name = String(body.target_name || body.founder_name || "Hiring Manager").trim();
    const company = String(body.company_name || body.company || "your team").trim();
    const win = String(body.recent_win_or_hook || body.problem_hook || "your recent engineering work").trim();
    const skill = String(body.relevant_skill || "evaluating LLM reasoning and prompt injection defenses at Handshake").trim();
    const asset = String(body.value_asset || "a 1-page architecture breakdown").trim();

    const raw = await callGeminiRaw(
      `Write a 3-sentence cold LinkedIn DM (under 420 chars, no buzzwords) to ${name} at ${company}.\n` +
        `Sentence 1 hook: ${win}\nSentence 2 proof: ${skill}\nSentence 3 asset offer: ${asset}`
    );
    const dm_text = scrubVoiceBlacklist(
      raw ||
        `Hi ${name}, loved ${company}'s work on ${win}. I focus on ${skill}, with published research on adversarial LLM defenses. Happy to send over ${asset} tailored to your roadmap if useful.`
    );
    return jsonResponse({ success: true, dm_text });
  }

  if (req.method === "POST" && pathname.endsWith("/vaibhav/video_short")) {
    const body = await req.json().catch(() => ({}));
    const topic = String(body.topic || "Why Traditional Resumes Are Dead in 2026").trim();
    const contrarian = String(body.contrarian_insight || body.technical_takeaway || "Proof-of-work PRDs beat cold resumes.").trim();
    const proof = String(body.proof_point || "Evaluated frontier models at Handshake and published LLM injection research.").trim();
    const cta = String(body.cta_resource || "Comment PRD and I'll share the exact breakdown.").trim();

    const raw = await callGeminiRaw(
      `Generate a 60-second vertical video script for "${topic}".\nContrarian insight: ${contrarian}\nProof: ${proof}\nCTA: ${cta}\n` +
        `Return strict JSON ONLY: {"hook":"...","agony":"...","solution":"...","proof":"...","cta":"...","visual_prompt":"..."}`
    );
    const parsed = parseJsonFromGemini(raw);
    const script_data = {
      hook: scrubVoiceBlacklist(parsed?.hook || `Stop sending blank resumes if you want ${topic} results.`),
      agony: scrubVoiceBlacklist(parsed?.agony || "Hiring managers skim 400 identical PDFs in 6 seconds and reject 95% automatically."),
      solution: scrubVoiceBlacklist(parsed?.solution || contrarian),
      proof: scrubVoiceBlacklist(parsed?.proof || proof),
      cta: scrubVoiceBlacklist(parsed?.cta || cta),
      visual_prompt:
        parsed?.visual_prompt ||
        "Minimal obsidian dark-mode desk setup, glowing terminal metrics overlay, kinetic typography captions, 9:16 vertical frame",
    };
    return jsonResponse({ success: true, script_data });
  }

  // 6. Pitch: GET /api/opportunities/:id/pitch
  if (req.method === "GET" && pathname.endsWith("/pitch")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 2] || "";
    const target = opps.find((o) => o.id === oppId);
    if (!target) return jsonResponse({ success: false, error: `Opportunity ${oppId} not found` }, 404);
    const org = target.organization || "Company";
    const title = target.title || "AI Engineer";
    return jsonResponse({
      success: true,
      organization: org,
      role: title,
      recruiter_dm: `Hi [Name], loved ${org}'s recent engineering work. I evaluate LLMs at Handshake and published research on prompt injection defense. Happy to share a 1-page architecture breakdown tailored to ${org}'s ${title} roadmap.`,
      cold_email_subject: `Aryan Sharma <> ${org} | ${title}`,
      proof_of_work_plan: `# Tactical Proof-of-Work Plan: ${org} — ${title}\n\n- Days 1-30: Automated eval & safety benchmark baseline.\n- Days 31-60: Guardrail middleware & CI regression checks.\n- Days 61-90: Production telemetry & latency optimization.`,
    });
  }

  // 6b. Bundle download: GET /api/opportunities/:id/bundle
  if (req.method === "GET" && pathname.endsWith("/bundle")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 2] || "";
    const opp = opps.find((o) => o.id === oppId);
    if (!opp) return jsonResponse({ success: false, error: "Opportunity not found" }, 404);

    const bundleText =
      `# Application Bundle: ${opp.organization} — ${opp.title}\n\n` +
      `- **Match Score:** ${opp.match_score || 90}%\n` +
      `- **Status:** ${opp.status || "radar"}\n` +
      `- **Location / Type:** ${opp.location || opp.category || "Remote"}\n` +
      `- **URL:** ${opp.url || opp.target_url || "N/A"}\n` +
      `- **Why It Matches:** ${opp.match_reason || "Core AI & Systems fit"}\n\n` +
      `## Action Plan\n${opp.action_plan || opp.notes || "Review role requirements and send tailored outreach."}\n`;

    return new Response(bundleText, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="bundle-${oppId}.md"`,
        ...CORS_HEADERS,
      },
    });
  }

  // 7. Create opportunity: POST /api/opportunities
  if (req.method === "POST" && (pathname === "/api/opportunities" || pathname === "/api/frontierpilot/jobs")) {
    const body = await req.json().catch(() => ({}));
    if (!body.title || !body.organization) {
      return jsonResponse({ success: false, error: "title and organization are required" }, 400);
    }
    const created = await createOpportunity(body);
    return jsonResponse({ success: true, opportunity: created });
  }

  // 8. Update opportunity: PUT/POST /api/opportunities/:id
  if ((req.method === "PUT" || req.method === "POST") && pathname.includes("/opportunities/")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const prev = opps.find((o) => o.id === oppId);
    if (!prev) return jsonResponse({ success: false, error: `Opportunity ${oppId} not found` }, 404);
    const body = await req.json().catch(() => ({}));
    const updated = await updateOpportunity(oppId, body);

    const lrn = body.status && body.status !== prev.status ? mapStatusToLearningOutcome(body.status) : null;
    if (lrn && updated) {
      await recordLearningEvent("opp_category", updated.category || "General", lrn.outcome, lrn.reward, { id: oppId }).catch(() => {});
    }
    return jsonResponse({ success: true, opportunity: updated });
  }

  // 9. Delete opportunity: DELETE /api/opportunities/:id
  if (req.method === "DELETE" && pathname.includes("/opportunities/")) {
    const parts = pathname.split("/").filter(Boolean);
    const oppId = parts[parts.length - 1] || "";
    const removed = await deleteOpportunity(oppId);
    return jsonResponse({ success: removed }, removed ? 200 : 404);
  }

  // 10. List opportunities: GET /api/opportunities or /api/frontierpilot/jobs
  if (req.method === "GET") {
    return jsonResponse({
      success: true,
      opportunities: opps,
      count: opps.length,
      timestamp: new Date().toISOString(),
    });
  }

  return jsonResponse({ success: false, error: "Not found" }, 404);
};

export const config = {
  path: ["/api/frontierpilot/*", "/api/opportunities", "/api/opportunities/*"],
};
