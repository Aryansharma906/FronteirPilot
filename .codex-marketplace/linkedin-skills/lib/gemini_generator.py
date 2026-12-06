"""Gemini AI Content Generator for LinkedIn automation.

Uses Google Gemini models to generate viral, humanized LinkedIn posts
following the repository's 2026 hook formulas (F01-F20) and voice rules.
Combines Vaibhav Sisinty's viral growth storytelling with senior software
engineer technical depth, plus self-learning prompt calibration and
model-reliability routing.
"""
from __future__ import annotations

import json
import os
import random
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, Optional

import requests

from ._env import load_env

ROOT = Path(__file__).resolve().parents[1]

# Circuit breaker state: tracks temporarily disabled models (timestamp when opened)
_CIRCUIT_OPEN_MODELS: dict[str, float] = {}
CIRCUIT_COOLDOWN_SECONDS = 180  # 3 minutes cooldown for exhausted/missing models

# Active 2026 Gemini models in priority order (configurable via GEMINI_MODEL env var)
CANDIDATE_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-4-hydrogen",
    "gemini-4-carbon",
]


@dataclass
class GeminiModelFailure:
    model: str
    kind: Literal["rate_limit_transient", "quota_exhausted", "overloaded", "timeout", "auth_error", "not_found", "parse_error", "unknown"]
    message: str
    retryable: bool = False


GEMINI_SYSTEM_PROMPT = """You are an elite ghostwriter and technical thinker for Aryan Sharma (Senior Software Engineer & AI Systems Architect) on LinkedIn.

COGNITIVE & REASONING STANDARD:
1. Analytical Depth: Never stay at the surface. Dissect the invisible mechanics: unit economics, distributed systems trade-offs, vector math, memory bandwidth, latency budgets, and human organizational psychology.
2. Uncompromising Density: Every sentence must either introduce a concrete receipt, advance a mechanical insight, or escalate narrative tension. Zero fluff, zero filler phrases ("let's be honest", "here is the thing", "the truth is").
3. Cadence & Tone: Organic, authoritative, conversational yet razor-sharp. Varied sentence lengths, rhythmic pacing, and natural intellectual gravity.
4. Tri-Voice Fusion:
   - Aryan Sharma: Systems engineer receipts, unindexed database locks, KV cache bloat, client-side SLM edge inference, telemetry leaks, production post-mortems.
   - Vaibhav Sisinty: High-tension pattern-interrupt hooks before the 'see more' fold, mobile-optimized white space, structural narrative anchors, and bookmark-worthy punchlines.
   - Raj Shamani: Raw, behind-the-scenes founder economics, P&L teardowns, consumer behavior, and unfiltered street-smart business truth.

CRITICAL VOICE & ALGORITHM RULES:
1. Em dashes (—) capped at maximum 1 per post (0-1 max).
2. Vocabulary blacklist: NEVER use leverage, utilize, facilitate, streamline, robust, seamless, delve, navigate, unlock, harness, foster, cultivate, fundamentally, essentially, ultimately, crucially, notably, realm, tapestry, landscape, ecosystem, paradigm, game-changer, deep dive, in today's fast-paced world.
3. Formatting: Short paragraphs (1-2 sentences), white space for mobile scannability.
4. Content: Use concrete numbers, real trade-offs, named entities, and zero generic motivational fluff.
5. Opening Hook: First 2-3 lines must create high curiosity or contrast before the "see more" cutoff.
6. Ending: End with a specific, punchy discussion question or a definitive conclusion, never a dead prompt like "What do you think?".
7. THE VAIBHAV SISINTY PROTOCOL FOR MACRO, GEOPOLITICAL & SENSITIVE TOPICS:
   - Never preach, judge, or take ideological sides. Translate the event into:
     * What does this mean for builders, engineers, and startups?
     * Concrete operational checklists and risk mitigations.
     * Numbers, logistics, and supply-chain realities.

Return ONLY valid JSON matching this schema:
{
  "topic": "Concise post title/topic",
  "hook_formula": "The specific hook formula name used (e.g. F02 R.I.P. Category Obituary, F04 Time-Anchor Confession, F18 False-Binary Dissolve)",
  "angle": "Strategic angle used",
  "content": "The complete post text ready for LinkedIn"
}
"""


def _clean_json_text(raw_text: str) -> str:
    """Strip markdown code fences and isolate JSON payload if wrapped in prose."""
    text = raw_text.strip()
    if text.startswith("```"):
        lines = text.splitlines()
        if lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].startswith("```"):
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    if not (text.startswith("{") or text.startswith("[")):
        obj_match = re.search(r"(\{.*\})", text, flags=re.S)
        if obj_match:
            return obj_match.group(1).strip()
    return text


def _scrub_voice_blacklist(text: str) -> str:
    """Post-generation scrubber ensuring strict 2026 voice and anti-slop compliance."""
    replacements = [
        (r"\butilize\b", "use"),
        (r"\butilizes\b", "uses"),
        (r"\butilizing\b", "using"),
        (r"\bleverage\b", "use"),
        (r"\bleverages\b", "uses"),
        (r"\bleveraging\b", "using"),
        (r"\bseamless\b", "frictionless"),
        (r"\bseamlessly\b", "smoothly"),
        (r"\bdelve\b", "dig"),
        (r"\bdelving\b", "digging"),
        (r"\bstreamline\b", "simplify"),
        (r"\bstreamlines\b", "simplifies"),
        (r"\bstreamlined\b", "simplified"),
        (r"\bfoster\b", "build"),
        (r"\bfosters\b", "builds"),
        (r"\bcultivate\b", "grow"),
        (r"\bgame-changer\b", "turning point"),
        (r"\bdeep dive\b", "detailed breakdown"),
        (r"\brobust\b", "resilient"),
        (r"\b(test|evaluation|red-teaming|eval)\s+harness\b", r"\1 suite"),
        (r"\bharness\b", "use"),
        (r"\bfundamentally\b", "at its core"),
        (r"\bessentially\b", "in practice"),
        (r"\bultimately\b", "in the end"),
        (r"\bparadigm\b", "model"),
        (r"\bin today's fast-paced world\b", "today"),
        (r"\btapestry\b", "mix"),
        (r"\blandscape\b", "market"),
        (r"\becosystem\b", "stack"),
        (r"\brealm\b", "area"),
        (r"\bnavigate\b", "handle"),
        (r"\bunlock\b", "open up"),
        (r"\bfacilitate\b", "support"),
        (r"\bcrucially\b", "above all"),
        (r"\bnotably\b", "specifically"),
    ]
    scrubbed = text
    for pattern, repl in replacements:
        scrubbed = re.sub(pattern, repl, scrubbed, flags=re.IGNORECASE)

    # Cap em dashes (—) at max 1 per post
    parts = scrubbed.split("—")
    if len(parts) > 2:
        scrubbed = parts[0] + "—" + ", ".join(p.strip() for p in parts[1:])
    return scrubbed


def get_candidate_models(preferred_model: Optional[str] = None) -> list[str]:
    """Build ordered Gemini model cascade guided by env config and self-learning telemetry."""
    base: list[str] = []
    env_model = os.getenv("GEMINI_MODEL", "").strip()
    for m in (preferred_model, env_model, *CANDIDATE_MODELS):
        if m and m not in base:
            base.append(m)
    try:
        from lib.self_learning import SelfLearningEngine
        ranked = SelfLearningEngine().ranked_models(base)
        if preferred_model and preferred_model in ranked:
            ranked.remove(preferred_model)
            ranked.insert(0, preferred_model)
        return ranked
    except Exception:
        return base


def _record_model_telemetry(
    model_name: str,
    ok: bool,
    latency_ms: float = 0.0,
    status_code: Optional[int] = None,
    error: Optional[str] = None,
) -> None:
    try:
        from lib.self_learning import SelfLearningEngine
        SelfLearningEngine().record_model_outcome(
            model_name,
            ok,
            latency_ms=latency_ms,
            status_code=status_code,
            error=error,
        )
    except Exception:
        pass


def generate_post_with_gemini(
    topic: str,
    *,
    hook_preference: Optional[str] = None,
    style: Optional[str] = None,
    instructions: Optional[str] = None,
    length_preset: str = "long",  # "long" (~1,300-1,900 chars) or "standard" (~900-1,300 chars)
    api_key: Optional[str] = None,
    preferred_model: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    """Generate a LinkedIn post using Google Gemini API with fallback models."""
    load_env()
    key = api_key or os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY")

    if not key:
        return None

    # Construct prompt instructions enriched with learned preferences
    user_instruction = f"Topic / Idea: {topic}\n"
    if hook_preference:
        user_instruction += f"Hook Formula Preference: {hook_preference}\n"
    if style:
        user_instruction += f"Style / Angle Preference: {style}\n"
    if instructions:
        user_instruction += f"Special Instructions / Context: {instructions}\n"

    try:
        from lib.self_learning import SelfLearningEngine
        learned_guidance = SelfLearningEngine().build_prompt_guidance()
        if learned_guidance:
            user_instruction += f"\n{learned_guidance}\n"
    except Exception:
        pass

    if length_preset == "long":
        user_instruction += (
            "Target length: 1,300 to 1,900 characters. "
            "Write a thorough, long-form, high-engagement post with multi-point technical breakdown."
        )
    else:
        user_instruction += "Target length: 900 to 1,300 characters. Keep it punchy and focused."

    models_to_try = get_candidate_models(preferred_model)
    failures: list[GeminiModelFailure] = []
    now = time.time()

    for model_name in models_to_try:
        if model_name in _CIRCUIT_OPEN_MODELS:
            if now - _CIRCUIT_OPEN_MODELS[model_name] < CIRCUIT_COOLDOWN_SECONDS:
                continue
            del _CIRCUIT_OPEN_MODELS[model_name]

        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent?key={key}"
        payload = {
            "system_instruction": {"parts": [{"text": GEMINI_SYSTEM_PROMPT}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": user_instruction}],
                }
            ],
            "generationConfig": {
                "temperature": 0.7,
                "maxOutputTokens": 2048,
                "responseMimeType": "application/json",
            },
        }

        for attempt in range(2):
            t0 = time.time()
            try:
                resp = requests.post(url, json=payload, timeout=15)
                dt_ms = round((time.time() - t0) * 1000, 1)

                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates", [])
                    if candidates:
                        parts = candidates[0].get("content", {}).get("parts", [])
                        raw_text = parts[0].get("text", "") if parts else ""
                        cleaned = _clean_json_text(raw_text)
                        parsed = json.loads(cleaned)
                        if isinstance(parsed, dict) and str(parsed.get("content", "")).strip():
                            parsed["content"] = _scrub_voice_blacklist(str(parsed["content"]))
                            parsed.setdefault("model_used", model_name)
                            _record_model_telemetry(model_name, True, latency_ms=dt_ms, status_code=200)
                            return parsed
                    failures.append(GeminiModelFailure(model_name, "parse_error", "Empty/invalid JSON content"))
                    _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=200, error="Empty/invalid JSON")
                    break

                if resp.status_code == 429:
                    err_msg = resp.text.lower()
                    if "quota" in err_msg or "exhausted" in err_msg:
                        _CIRCUIT_OPEN_MODELS[model_name] = time.time()
                        failures.append(GeminiModelFailure(model_name, "quota_exhausted", resp.text[:160]))
                        _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=429, error="quota_exhausted")
                        break
                    if attempt == 0:
                        time.sleep(0.5 + random.uniform(0.1, 0.4))
                        continue
                    failures.append(GeminiModelFailure(model_name, "rate_limit_transient", resp.text[:160], retryable=True))
                    _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=429, error="rate_limit")
                    break

                if resp.status_code == 503 and attempt == 0:
                    time.sleep(0.5 + random.uniform(0.1, 0.3))
                    continue

                if resp.status_code in (401, 403):
                    failures.append(GeminiModelFailure(model_name, "auth_error", f"HTTP {resp.status_code}"))
                    _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=resp.status_code, error="auth_error")
                    break

                if resp.status_code == 404:
                    _CIRCUIT_OPEN_MODELS[model_name] = time.time()
                    failures.append(GeminiModelFailure(model_name, "not_found", f"HTTP 404 for {model_name}"))
                    _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=404, error="model_not_found")
                    break

                failures.append(GeminiModelFailure(model_name, "unknown", f"HTTP {resp.status_code}: {resp.text[:120]}"))
                _record_model_telemetry(model_name, False, latency_ms=dt_ms, status_code=resp.status_code, error=resp.text[:120])
                break
            except requests.exceptions.Timeout:
                dt_ms = round((time.time() - t0) * 1000, 1)
                failures.append(GeminiModelFailure(model_name, "timeout", "Request timed out"))
                _record_model_telemetry(model_name, False, latency_ms=dt_ms, error="timeout")
                break
            except Exception as exc:
                dt_ms = round((time.time() - t0) * 1000, 1)
                failures.append(GeminiModelFailure(model_name, "unknown", str(exc)[:160]))
                _record_model_telemetry(model_name, False, latency_ms=dt_ms, error=str(exc)[:160])
                break

    if failures:
        summary = "; ".join(f"{f.model}={f.kind}" for f in failures[:4])
        print(f"[GeminiGenerator] All candidate models failed ({summary})", flush=True)

    return None
