/**
 * Slack Interactivity Endpoint on Netlify Functions (/api/slack/interactions).
 * Verifies Slack HMAC-SHA256 signature and executes 1-tap Approve/Reject.
 */
import crypto from "node:crypto";
import {
  approveAndPublishDraft,
  getEnv,
  getSiteUrl,
  rejectDraft,
} from "./_publisher.mjs";

function verifySlackSignature(rawBody, headers) {
  const signingSecret = getEnv("SLACK_SIGNING_SECRET");
  if (!signingSecret) return false; // Fail-closed: require SLACK_SIGNING_SECRET

  const timestamp = headers.get("x-slack-request-timestamp") || "";
  const signature = headers.get("x-slack-signature") || "";
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) {
    return false;
  }

  const base = `v0:${timestamp}:${rawBody}`;
  const expected =
    "v0=" + crypto.createHmac("sha256", signingSecret).update(base).digest("hex");

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export default async (req) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  const rawBody = await req.text();
  if (!verifySlackSignature(rawBody, req.headers)) {
    return new Response(JSON.stringify({ error: "Invalid Slack signature" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }

  let payload = {};
  const contentType = req.headers.get("content-type") || "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(rawBody);
    const rawPayload = params.get("payload");
    if (rawPayload) {
      payload = JSON.parse(rawPayload);
    }
  } else {
    try {
      payload = JSON.parse(rawBody);
    } catch (_) {}
  }

  const action = payload.actions?.[0];
  const actionVal = action?.value || "";
  const userName =
    payload.user?.name || payload.user?.username || "Aryan (Slack)";
  const siteUrl = getSiteUrl(req.url);

  if (!actionVal.includes(":")) {
    return new Response(JSON.stringify({ text: "No valid action value received" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const [actionType, draftId] = actionVal.split(":", 2);
  let result;
  if (actionType === "approve") {
    result = await approveAndPublishDraft(draftId, userName, null, siteUrl);
  } else if (actionType === "reject") {
    result = await rejectDraft(draftId, userName, siteUrl);
  } else {
    return new Response(JSON.stringify({ text: `Unknown action: ${actionType}` }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (result.blocks) {
    return new Response(
      JSON.stringify({
        replace_original: true,
        blocks: result.blocks,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  return new Response(
    JSON.stringify({ text: result.error || "Processed" }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
};

export const config = {
  path: "/api/slack/interactions",
};
