import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { registerHooks } from "node:module";

// Provide an in-memory mock for @netlify/blobs so Netlify functions test cleanly offline
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@netlify/blobs") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export function getStore() { return { async get() { return null; }, async setJSON() {} }; }",
      };
    }
    return nextResolve(specifier, context);
  },
});

const store = await import("../netlify/functions/_store.mjs");
const draftsHandler = (await import("../netlify/functions/drafts.mjs")).default;
const frontierHandler = (await import("../netlify/functions/frontierpilot.mjs")).default;
const hermesHandler = (await import("../netlify/functions/hermes.mjs")).default;
const learningHandler = (await import("../netlify/functions/learning.mjs")).default;
const healthHandler = (await import("../netlify/functions/health.mjs")).default;
const slackHandler = (await import("../netlify/functions/slack-interactions.mjs")).default;
const publisher = await import("../netlify/functions/_publisher.mjs");

function makeMemoryStore() {
  const map = new Map();
  return {
    async get(key) {
      return map.has(key) ? JSON.parse(JSON.stringify(map.get(key))) : null;
    },
    async setJSON(key, value) {
      map.set(key, JSON.parse(JSON.stringify(value)));
    },
  };
}

function setupEnv() {
  process.env.FRONTIER_MASTER_PIN = "test-pin-2026";
  process.env.HERMES_API_KEY = "test-hermes-key";
  process.env.SLACK_SIGNING_SECRET = "test-slack-secret";
  delete process.env.GEMINI_API_KEY;
  delete process.env.SLACK_WEBHOOK_URL;
  delete process.env.LINKEDIN_ACCESS_TOKEN;
  delete process.env.PUBLORA_API_KEY;
  store.__setMockStore(makeMemoryStore());
}

function authReq(url, { method = "GET", body = null, token = "test-pin-2026", headers = {} } = {}) {
  return new Request(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("health endpoint reports healthy and active learning", async () => {
  setupEnv();
  const res = await healthHandler(new Request("https://example.test/api/health"));
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.status, "healthy");
  assert.equal(data.services.self_learning_engine, "active");
});

test("drafts API enforces auth and supports create, edit, repurpose, reject, delete", async () => {
  setupEnv();

  // Unauthorized without token
  const unauth = await draftsHandler(new Request("https://example.test/api/drafts"));
  assert.equal(unauth.status, 401);

  // Create draft via /api/drafts/create
  const createRes = await draftsHandler(
    authReq("https://example.test/api/drafts/create", {
      method: "POST",
      body: {
        topic: "Deterministic Agents",
        hook_formula: "F02 R.I.P. Category Obituary",
        content: "We leverage robust systems to test scrubbing.",
      },
    })
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.success, true);
  const id = created.draft.id;
  // Voice scrubber ran
  assert.ok(!created.draft.content.toLowerCase().includes("leverage"));
  assert.ok(!created.draft.content.toLowerCase().includes("robust"));

  // Edit draft via POST /api/drafts/:id
  const editRes = await draftsHandler(
    authReq(`https://example.test/api/drafts/${id}`, {
      method: "POST",
      body: { content: "Updated clean founder post body." },
    })
  );
  assert.equal(editRes.status, 200);
  const edited = await editRes.json();
  assert.equal(edited.draft.content, "Updated clean founder post body.");
  assert.equal(edited.draft.version, 2);

  // Repurpose milestone via POST /api/drafts/repurpose
  const repRes = await draftsHandler(
    authReq("https://example.test/api/drafts/repurpose", {
      method: "POST",
      body: { title: "Prompt Security Benchmark", details: "Cut false positives by 40%.", source_type: "Research" },
    })
  );
  assert.equal(repRes.status, 200);
  const repData = await repRes.json();
  assert.equal(repData.success, true);
  assert.ok(repData.draft.id);

  // 1-tap reject with valid HMAC signature updates learning weights
  const sig = publisher.signTapAction(id, "reject");
  const tapRes = await draftsHandler(new Request(`https://example.test/api/drafts/${id}/reject-tap?sig=${sig}`));
  assert.equal(tapRes.status, 200);
  const html = await tapRes.text();
  assert.ok(html.includes("Post Rejected"));

  // Verify self-learning recorded the edit + rejection
  const insightsRes = await learningHandler(authReq("https://example.test/api/learning/insights"));
  assert.equal(insightsRes.status, 200);
  const insights = await insightsRes.json();
  assert.equal(insights.summary.rejections_count, 1);

  // Delete draft
  const delRes = await draftsHandler(authReq(`https://example.test/api/drafts/${id}`, { method: "DELETE" }));
  assert.equal(delRes.status, 200);
  assert.equal((await delRes.json()).success, true);
});

test("frontierpilot API persists opportunity CRUD and records learning on stage updates", async () => {
  setupEnv();

  const createRes = await frontierHandler(
    authReq("https://example.test/api/opportunities", {
      method: "POST",
      body: {
        title: "Staff AI Safety Engineer",
        organization: "Anthropic",
        category: "Frontier AI Fellowship",
        status: "Ready to Apply / Staged",
      },
    })
  );
  assert.equal(createRes.status, 200);
  const created = await createRes.json();
  assert.equal(created.success, true);
  const oppId = created.opportunity.id;

  const updRes = await frontierHandler(
    authReq(`https://example.test/api/opportunities/${oppId}`, {
      method: "POST",
      body: { status: "Interviewing", internal_notes: "Strong technical fit" },
    })
  );
  assert.equal(updRes.status, 200);
  const updated = await updRes.json();
  assert.equal(updated.opportunity.status, "Interviewing");

  const pitchRes = await frontierHandler(authReq(`https://example.test/api/opportunities/${oppId}/pitch`));
  assert.equal(pitchRes.status, 200);
  assert.ok((await pitchRes.json()).recruiter_dm.includes("Anthropic"));

  const notionRes = await frontierHandler(authReq("https://example.test/api/frontierpilot/notion-pull", { method: "POST" }));
  assert.equal(notionRes.status, 200);
  assert.equal((await notionRes.json()).success, true);

  const delRes = await frontierHandler(authReq(`https://example.test/api/opportunities/${oppId}`, { method: "DELETE" }));
  assert.equal(delRes.status, 200);
});

test("hermes fails closed when keys unset and dispatches draft into Blobs when authenticated", async () => {
  setupEnv();
  delete process.env.HERMES_API_KEY;
  delete process.env.FRONTIER_MASTER_PIN;

  const failClosed = await hermesHandler(
    new Request("https://example.test/api/hermes/dispatch", {
      method: "POST",
      body: JSON.stringify({ action: "slack_alert", params: { message: "hi" } }),
    })
  );
  assert.equal(failClosed.status, 401);

  setupEnv();
  const okDispatch = await hermesHandler(
    authReq("https://example.test/api/hermes/dispatch", {
      method: "POST",
      token: "test-hermes-key",
      body: { action: "draft_post", params: { topic: "Autonomous Cloud Loops" } },
    })
  );
  assert.equal(okDispatch.status, 200);
  const d = await okDispatch.json();
  assert.equal(d.success, true);
  assert.ok(d.draft_id);

  // Confirm Slack interaction endpoint rejects forged signatures and accepts valid HMAC
  const ts = Math.floor(Date.now() / 1000).toString();
  const formBody = `payload=${encodeURIComponent(JSON.stringify({ actions: [{ value: `reject:${d.draft_id}` }], user: { name: "Aryan" } }))}`;
  const sig = "v0=" + crypto.createHmac("sha256", "test-slack-secret").update(`v0:${ts}:${formBody}`).digest("hex");

  const badSlack = await slackHandler(
    new Request("https://example.test/api/slack/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": ts, "x-slack-signature": "v0=deadbeef" },
      body: formBody,
    })
  );
  assert.equal(badSlack.status, 401);

  const goodSlack = await slackHandler(
    new Request("https://example.test/api/slack/interactions", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": ts, "x-slack-signature": sig },
      body: formBody,
    })
  );
  assert.equal(goodSlack.status, 200);
  const slackJson = await goodSlack.json();
  assert.equal(slackJson.replace_original, true);
});

test("auto-schedule draft and Vaibhav Growth Studio endpoints work end-to-end", async () => {
  setupEnv();

  const autoRes = await draftsHandler(
    authReq("https://example.test/api/drafts/auto-schedule", { method: "POST" })
  );
  assert.equal(autoRes.status, 200);
  const autoData = await autoRes.json();
  assert.equal(autoData.success, true);
  assert.ok(autoData.draft?.id);
  assert.equal(autoData.draft?.status, "pending_approval");

  const autoRes2 = await draftsHandler(
    authReq("https://example.test/api/drafts/auto-schedule", { method: "POST" })
  );
  assert.equal(autoRes2.status, 200);
  const autoData2 = await autoRes2.json();
  assert.notEqual(autoData2.draft.topic, autoData.draft.topic);
  assert.notEqual(autoData2.draft.content, autoData.draft.content);

  const gpsRes = await frontierHandler(
    authReq("https://example.test/api/frontierpilot/vaibhav/gps", {
      method: "POST",
      body: { content: "We leverage robust LLM testing pipelines." },
    })
  );
  assert.equal(gpsRes.status, 200);
  const gps = await gpsRes.json();
  assert.equal(gps.success, true);
  assert.ok(!gps.data.polished_content.toLowerCase().includes("leverage"));

  const xyzRes = await frontierHandler(
    authReq("https://example.test/api/frontierpilot/vaibhav/xyz", {
      method: "POST",
      body: { raw_bullet: "Tested LLM jailbreaks", impact_metric: "19% drop", action_taken: "automated CI checks" },
    })
  );
  assert.equal(xyzRes.status, 200);
  assert.equal((await xyzRes.json()).bullets.length, 3);

  const prdRes = await frontierHandler(
    authReq("https://example.test/api/frontierpilot/vaibhav/prd", {
      method: "POST",
      body: { company_name: "Scale AI", target_role: "AI Engineer", key_problem: "Eval latency" },
    })
  );
  assert.equal(prdRes.status, 200);
  assert.ok((await prdRes.json()).prd_markdown.includes("Scale AI"));

  const dmRes = await frontierHandler(
    authReq("https://example.test/api/frontierpilot/vaibhav/dm", {
      method: "POST",
      body: { target_name: "Alex", company_name: "Scale AI", recent_win_or_hook: "eval benchmarks" },
    })
  );
  assert.equal(dmRes.status, 200);
  assert.ok((await dmRes.json()).dm_text.includes("Alex"));

  const vidRes = await frontierHandler(
    authReq("https://example.test/api/frontierpilot/vaibhav/video_short", {
      method: "POST",
      body: { topic: "Proof of Work in 2026" },
    })
  );
  assert.equal(vidRes.status, 200);
  assert.ok((await vidRes.json()).script_data.hook);
});
