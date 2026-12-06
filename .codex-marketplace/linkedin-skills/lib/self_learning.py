"""Self-Learning Intelligence & Calibration Engine for FrontierPilot.

Closes the feedback loop across content generation, human approvals,
live LinkedIn engagement, career radar decisions, RSS signal sources,
and Gemini model selection using Bayesian Beta-Bernoulli + UCB1 bandits
persisted in SQLite WAL and mirrored to portable JSON.
"""
from __future__ import annotations

import json
import math
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence

from lib.database import (
    ROOT,
    db_get_learning_weights,
    db_list_drafts,
    db_list_learning_events,
    db_record_learning_event,
)

PROFILE_JSON = ROOT / "testing" / "self_learning_profile.json"

OUTCOME_REWARDS: Dict[str, float] = {
    "approved": 0.85,
    "scheduled": 0.90,
    "published": 1.00,
    "edited_approved": 0.70,
    "edited": 0.55,
    "rejected": 0.00,
}

OPP_OUTCOME_REWARDS: Dict[str, float] = {
    "approve_job": 0.85,
    "applied": 0.90,
    "interviewing": 1.00,
    "offered": 1.00,
    "reject_job": 0.00,
}


def normalize_hook_key(hook_formula: Optional[str]) -> str:
    """Normalize hook formula variants (e.g. 'F02 R.I.P. ...') to a clean key."""
    raw = (hook_formula or "").strip()
    if not raw:
        return "Standard Hook"
    m = re.match(r"^(F\d{1,2})\b", raw, flags=re.IGNORECASE)
    if m:
        return m.group(1).upper()
    return raw[:48]


def classify_length_band(char_count: int) -> str:
    if char_count <= 0:
        return "unknown"
    if char_count < 800:
        return "short (<800)"
    if char_count <= 1400:
        return "optimal (800-1400)"
    if char_count <= 2200:
        return "long (1400-2200)"
    return "ultra (>2200)"


def _topic_tokens(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower()) if w not in {"the", "and", "for", "with", "that", "this", "why", "how", "what"}}


def _topic_similarity(a: str, b: str) -> float:
    ta, tb = _topic_tokens(a), _topic_tokens(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / max(1, len(ta | tb))


class SelfLearningEngine:
    """Persistent Bayesian + UCB1 self-learning engine across all automation loops."""

    def __init__(self, profile_path: Optional[Path] = None):
        self.profile_path = profile_path or PROFILE_JSON

    # ------------------------------------------------------------------
    # Event Recording
    # ------------------------------------------------------------------

    def record_draft_outcome(
        self,
        draft: Dict[str, Any],
        outcome: str,
        *,
        actor: str = "system",
        engagement: Optional[Dict[str, Any]] = None,
        event_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Learn from draft approval, rejection, edit, scheduling, or publication."""
        draft_id = str(draft.get("id") or "unknown")
        reward = OUTCOME_REWARDS.get(outcome, 0.5)
        hook_key = normalize_hook_key(draft.get("hook_formula") or draft.get("hookFormula"))
        angle_key = (draft.get("angle") or "General").strip()[:60] or "General"
        content = draft.get("content") or draft.get("draft_text") or ""
        char_count = int(draft.get("char_count") or len(content))
        length_key = classify_length_band(char_count)
        topic = (draft.get("topic") or "LinkedIn Post").strip()

        if engagement:
            likes = float(engagement.get("likes") or engagement.get("numLikes") or 0)
            comments = float(engagement.get("comments") or engagement.get("numComments") or 0)
            shares = float(engagement.get("shares") or engagement.get("numShares") or 0)
            eng_score = likes + (3.0 * comments) + (5.0 * shares)
            # Blend base outcome reward with normalized engagement signal
            eng_reward = min(1.0, eng_score / 40.0)
            reward = round(0.4 * reward + 0.6 * eng_reward, 4)

        meta = {
            "topic": topic[:120],
            "hook_raw": draft.get("hook_formula") or draft.get("hookFormula"),
            "angle": angle_key,
            "char_count": char_count,
            "actor": actor,
        }
        if engagement:
            meta["engagement"] = engagement

        eid_base = event_id
        res = db_record_learning_event(
            "hook_formula",
            hook_key,
            outcome,
            reward,
            entity_id=draft_id,
            metadata=meta,
            event_id=f"{eid_base}:hook" if eid_base else None,
        )
        db_record_learning_event(
            "content_angle",
            angle_key,
            outcome,
            reward,
            entity_id=draft_id,
            metadata={"topic": topic[:120]},
            event_id=f"{eid_base}:angle" if eid_base else None,
        )
        if length_key != "unknown":
            db_record_learning_event(
                "length_band",
                length_key,
                outcome,
                reward,
                entity_id=draft_id,
                metadata={"char_count": char_count},
                event_id=f"{eid_base}:len" if eid_base else None,
            )
        db_record_learning_event(
            "topic_history",
            topic[:120],
            outcome,
            reward,
            entity_id=draft_id,
            metadata={"hook": hook_key},
            event_id=f"{eid_base}:topic" if eid_base else None,
        )
        self.export_profile()
        return res

    def record_opportunity_outcome(
        self,
        opp: Dict[str, Any],
        outcome: str,
        *,
        event_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Learn user preference over career opportunity categories, tags, and locations."""
        opp_id = str(opp.get("id") or "unknown")
        reward = OPP_OUTCOME_REWARDS.get(outcome, 0.5)
        cat = (opp.get("category") or "General").strip()[:60]
        location = (opp.get("location") or "Unspecified").strip()[:60]
        tags = opp.get("matching_skills") or opp.get("tags") or []

        res = db_record_learning_event(
            "opp_category",
            cat,
            outcome,
            reward,
            entity_id=opp_id,
            metadata={"organization": opp.get("organization"), "title": opp.get("title")},
            event_id=f"{event_id}:cat" if event_id else None,
        )
        db_record_learning_event(
            "opp_location",
            location,
            outcome,
            reward,
            entity_id=opp_id,
            event_id=f"{event_id}:loc" if event_id else None,
        )
        for idx, tag in enumerate(list(tags)[:5]):
            tag_s = str(tag).strip()[:40]
            if tag_s:
                db_record_learning_event(
                    "opp_tag",
                    tag_s,
                    outcome,
                    reward,
                    entity_id=opp_id,
                    event_id=f"{event_id}:tag:{idx}" if event_id else None,
                )
        self.export_profile()
        return res

    def record_model_outcome(
        self,
        model_name: str,
        ok: bool,
        *,
        latency_ms: float = 0.0,
        status_code: Optional[int] = None,
        error: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Track empirical Gemini model reliability and latency."""
        outcome = "success" if ok else f"error_{status_code or 'exception'}"
        reward = 1.0 if ok else (0.2 if status_code in (429, 503) else 0.0)
        return db_record_learning_event(
            "gemini_model",
            model_name,
            outcome,
            reward,
            latency_ms=latency_ms,
            metadata={"status_code": status_code, "error": (error or "")[:160]},
        )

    def record_feed_outcome(
        self,
        source_name: str,
        ok: bool,
        *,
        items_count: int = 0,
        latency_ms: float = 0.0,
        error: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Track RSS/trend source reliability so failing feeds are auto-demoted."""
        outcome = "ok" if (ok and items_count > 0) else ("empty" if ok else "failed")
        reward = 1.0 if (ok and items_count > 0) else (0.3 if ok else 0.0)
        return db_record_learning_event(
            "rss_source",
            source_name,
            outcome,
            reward,
            latency_ms=latency_ms,
            metadata={"items_count": items_count, "error": (error or "")[:160]},
        )

    # ------------------------------------------------------------------
    # Decision Policies & Bandit Selection
    # ------------------------------------------------------------------

    @staticmethod
    def _posterior_mean(row: Dict[str, Any]) -> float:
        a = float(row.get("alpha", 1.0))
        b = float(row.get("beta", 1.0))
        return a / max(1e-6, a + b)

    def ranked_models(self, candidates: Sequence[str]) -> List[str]:
        """Order Gemini models by learned reliability while keeping cold-start order."""
        weights = {w["item_key"]: w for w in db_get_learning_weights("gemini_model")}
        if not weights:
            return list(candidates)

        def score(idx_and_name: tuple[int, str]) -> tuple[float, float, int]:
            idx, name = idx_and_name
            w = weights.get(name)
            if not w or int(w.get("pulls", 0)) == 0:
                # Optimistic exploration prior below proven-working models (>= 0.66)
                # yet above failing models (< 0.50)
                return (0.65, 0.0, -idx)
            mean = self._posterior_mean(w)
            last_out = str(w.get("last_outcome") or "")
            # Strongly penalize hard 404/400/403 non-existent or auth failures
            if any(code in last_out for code in ("404", "400", "403")):
                mean *= 0.25
            latency_penalty = min(0.01, float(w.get("avg_latency_ms") or 0.0) / 1000000.0)
            return (mean - latency_penalty, -float(w.get("avg_latency_ms") or 0.0), -idx)

        ordered = sorted(enumerate(candidates), key=score, reverse=True)
        return [name for _, name in ordered]

    def ranked_feeds(self, feed_map: Dict[str, str]) -> List[tuple[str, str]]:
        """Order RSS feeds by learned success rate so healthy feeds run first."""
        weights = {w["item_key"]: w for w in db_get_learning_weights("rss_source")}
        if not weights:
            return list(feed_map.items())

        def score(item: tuple[str, str]) -> float:
            name, _ = item
            w = weights.get(name)
            if not w or int(w.get("pulls", 0)) == 0:
                return 0.70
            return self._posterior_mean(w)

        return sorted(feed_map.items(), key=score, reverse=True)

    def recent_topics(self, cooldown_days: int = 14) -> List[str]:
        """Return topics queued or logged within the novelty cooldown window."""
        cutoff = datetime.now(timezone.utc) - timedelta(days=cooldown_days)
        seen: List[str] = []
        for d in db_list_drafts():
            ts = d.get("created_at") or ""
            try:
                dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                if dt >= cutoff and d.get("topic"):
                    seen.append(str(d["topic"]))
            except Exception:
                if d.get("topic"):
                    seen.append(str(d["topic"]))
        for evt in db_list_learning_events("topic_history", limit=50):
            if evt.get("item_key"):
                seen.append(str(evt["item_key"]))
        return seen

    def select_topic_and_hook(
        self,
        candidates: Sequence[Dict[str, str]],
        *,
        cooldown_days: int = 14,
    ) -> Dict[str, Any]:
        """Pick the highest-UCB1 topic + hook formula while avoiding recent repeats."""
        if not candidates:
            raise ValueError("candidates must be non-empty")

        hook_weights = {w["item_key"]: w for w in db_get_learning_weights("hook_formula")}
        angle_weights = {w["item_key"]: w for w in db_get_learning_weights("content_angle")}
        total_pulls = sum(int(w.get("pulls", 0)) for w in hook_weights.values()) + 1
        recent = self.recent_topics(cooldown_days=cooldown_days)

        best_choice: Optional[Dict[str, Any]] = None
        best_score = -1e9

        for idx, cand in enumerate(candidates):
            topic = cand.get("topic", "")
            hook = normalize_hook_key(cand.get("hook_formula"))
            angle = (cand.get("angle") or "General").strip()

            hw = hook_weights.get(hook)
            aw = angle_weights.get(angle)

            if hw and int(hw.get("pulls", 0)) > 0:
                h_mean = self._posterior_mean(hw)
                h_ucb = h_mean + 0.35 * math.sqrt(math.log(total_pulls + 1) / int(hw["pulls"]))
            else:
                # Optimistic prior for unexplored formulas (encourages controlled exploration)
                h_ucb = 0.80

            a_mean = self._posterior_mean(aw) if aw else 0.55

            # Penalize topics too similar to recent history
            max_sim = max((_topic_similarity(topic, prev) for prev in recent), default=0.0)
            novelty_penalty = 0.65 * max_sim

            score = (0.65 * h_ucb) + (0.35 * a_mean) - novelty_penalty - (idx * 0.001)
            if score > best_score:
                best_score = score
                best_choice = {
                    **cand,
                    "normalized_hook": hook,
                    "ucb_score": round(score, 4),
                    "novelty_penalty": round(novelty_penalty, 4),
                }

        assert best_choice is not None
        return best_choice

    def build_prompt_guidance(self) -> str:
        """Synthesize learned editorial preferences to inject into Gemini prompts."""
        hooks = [w for w in db_get_learning_weights("hook_formula") if int(w.get("pulls", 0)) > 0]
        lengths = [w for w in db_get_learning_weights("length_band") if int(w.get("pulls", 0)) > 0]
        angles = [w for w in db_get_learning_weights("content_angle") if int(w.get("pulls", 0)) > 0]
        recent_events = db_list_learning_events(limit=30)

        lines: List[str] = []
        if hooks:
            top_hooks = [f"{h['item_key']} ({round(self._posterior_mean(h) * 100)}% win)" for h in hooks[:3]]
            weak_hooks = [
                h["item_key"]
                for h in hooks
                if int(h.get("pulls", 0)) >= 2 and self._posterior_mean(h) < 0.40
            ]
            lines.append(f"- Top-performing hook formulas: {', '.join(top_hooks)}")
            if weak_hooks:
                lines.append(f"- Low-approval hooks to avoid repeating unless refreshed: {', '.join(weak_hooks[:3])}")

        if angles:
            top_angles = [a["item_key"] for a in angles[:2] if self._posterior_mean(a) >= 0.55]
            if top_angles:
                lines.append(f"- High-resonance strategic angles: {', '.join(top_angles)}")

        if lengths:
            best_len = max(lengths, key=self._posterior_mean)
            lines.append(f"- Historically preferred length band: {best_len['item_key']}")

        rejected_topics = [
            (e.get("metadata") or {}).get("topic")
            for e in recent_events
            if e.get("domain") == "hook_formula" and e.get("outcome") == "rejected"
        ]
        rejected_topics = [t for t in rejected_topics if t][:2]
        if rejected_topics:
            lines.append(f"- Recent rejected topics/framings to steer away from: {'; '.join(rejected_topics)}")

        if not lines:
            return ""
        return "SELF-LEARNING EDITORIAL CALIBRATION (learned from prior approvals & rejections):\n" + "\n".join(lines)

    def rerank_opportunities(self, opps: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """Apply bounded learned affinity calibration (-8..+8 pts) to opportunity match scores."""
        cat_w = {w["item_key"]: self._posterior_mean(w) for w in db_get_learning_weights("opp_category") if int(w.get("pulls", 0)) > 0}
        tag_w = {w["item_key"]: self._posterior_mean(w) for w in db_get_learning_weights("opp_tag") if int(w.get("pulls", 0)) > 0}
        loc_w = {w["item_key"]: self._posterior_mean(w) for w in db_get_learning_weights("opp_location") if int(w.get("pulls", 0)) > 0}

        if not (cat_w or tag_w or loc_w):
            return opps

        calibrated: List[Dict[str, Any]] = []
        for opp in opps:
            base = int(opp.get("match_score", 88))
            signals: List[float] = []
            reasons: List[str] = []

            cat = (opp.get("category") or "").strip()
            if cat in cat_w:
                signals.append(cat_w[cat] - 0.5)
                reasons.append(f"category={cat}")

            loc = (opp.get("location") or "").strip()
            if loc in loc_w:
                signals.append(loc_w[loc] - 0.5)

            for tag in (opp.get("matching_skills") or opp.get("tags") or [])[:5]:
                ts = str(tag).strip()
                if ts in tag_w:
                    signals.append(tag_w[ts] - 0.5)

            delta = 0
            if signals:
                avg_shift = sum(signals) / len(signals)
                delta = max(-8, min(8, round(avg_shift * 16)))

            copy_opp = dict(opp)
            copy_opp["learned_delta"] = delta
            copy_opp["learned_score"] = max(0, min(100, base + delta))
            if delta != 0 and reasons:
                copy_opp["learning_reason"] = f"{'+' if delta > 0 else ''}{delta} pts from historical {', '.join(reasons[:2])}"
            calibrated.append(copy_opp)

        calibrated.sort(key=lambda o: int(o.get("learned_score", o.get("match_score", 0))), reverse=True)
        return calibrated

    # ------------------------------------------------------------------
    # History Bootstrap & Reporting
    # ------------------------------------------------------------------

    def bootstrap_from_history(
        self,
        drafts: Optional[List[Dict[str, Any]]] = None,
        opps: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, int]:
        """Idempotently ingest existing drafts & opportunities into learning memory."""
        drafts = drafts if drafts is not None else db_list_drafts()
        if opps is None:
            try:
                from lib.frontierpilot_integrator import FrontierPilotIntegrator
                opps = FrontierPilotIntegrator().load_opportunities()
            except Exception:
                opps = []

        draft_synced = 0
        for d in drafts:
            st = (d.get("status") or "").lower()
            if st in ("approved", "scheduled", "published", "rejected"):
                res = self.record_draft_outcome(
                    d,
                    st,
                    actor=d.get("approved_by") or "bootstrap",
                    event_id=f"boot_draft_{d.get('id')}_{st}",
                )
                if not res.get("idempotent_duplicate"):
                    draft_synced += 1

        opp_synced = 0
        for o in opps:
            st = (o.get("status") or "").lower()
            outcome = None
            if "offered" in st or "accepted" in st:
                outcome = "offered"
            elif "interview" in st:
                outcome = "interviewing"
            elif "applied" in st:
                outcome = "applied"
            elif "approved" in st:
                outcome = "approve_job"
            elif "archived" in st or "passed" in st:
                outcome = "reject_job"
            if outcome:
                res = self.record_opportunity_outcome(
                    o,
                    outcome,
                    event_id=f"boot_opp_{o.get('id')}_{outcome}",
                )
                if not res.get("idempotent_duplicate"):
                    opp_synced += 1

        self.export_profile()
        return {"drafts_ingested": draft_synced, "opportunities_ingested": opp_synced}

    def get_insights_report(self) -> Dict[str, Any]:
        """Compute structured self-learning analytics across all tracked domains."""
        all_weights = db_get_learning_weights()
        by_domain: Dict[str, List[Dict[str, Any]]] = {}
        for w in all_weights:
            dom = w["domain"]
            enriched = {
                **w,
                "win_rate": round(self._posterior_mean(w), 4),
                "avg_reward": round(float(w.get("total_reward", 0.0)) / max(1, int(w.get("pulls", 1))), 4),
            }
            by_domain.setdefault(dom, []).append(enriched)

        events = db_list_learning_events(limit=50)
        draft_events = [e for e in events if e.get("domain") == "hook_formula"]
        approvals = sum(1 for e in draft_events if e.get("outcome") in ("approved", "scheduled", "published", "edited_approved"))
        rejections = sum(1 for e in draft_events if e.get("outcome") == "rejected")
        total_decisions = approvals + rejections

        return {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "summary": {
                "total_events_sampled": len(events),
                "approval_rate": round(approvals / total_decisions, 4) if total_decisions else None,
                "approvals_count": approvals,
                "rejections_count": rejections,
                "top_hook_formula": (by_domain.get("hook_formula") or [{}])[0].get("item_key"),
                "preferred_length_band": (by_domain.get("length_band") or [{}])[0].get("item_key"),
                "top_model": (by_domain.get("gemini_model") or [{}])[0].get("item_key"),
            },
            "domains": by_domain,
            "prompt_guidance": self.build_prompt_guidance(),
            "recent_events": events[:15],
        }

    def export_profile(self, path: Optional[Path] = None) -> Path:
        """Persist portable JSON learning snapshot for CI/Netlify/inspection."""
        target = path or self.profile_path
        target.parent.mkdir(parents=True, exist_ok=True)
        report = self.get_insights_report()
        target.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
        return target

    def format_slack_learning_digest(self) -> str:
        """Return concise Slack mrkdwn summary of what the workflow has learned."""
        report = self.get_insights_report()
        s = report["summary"]
        hooks = report["domains"].get("hook_formula", [])[:3]
        cats = report["domains"].get("opp_category", [])[:2]
        models = report["domains"].get("gemini_model", [])[:2]

        hook_str = ", ".join(f"`{h['item_key']}` ({round(h['win_rate'] * 100)}%)" for h in hooks) or "cold-start"
        cat_str = ", ".join(f"`{c['item_key']}` ({round(c['win_rate'] * 100)}%)" for c in cats) or "cold-start"
        model_str = ", ".join(f"`{m['item_key']}` ({round(m['win_rate'] * 100)}%)" for m in models) or "default"
        rate = f"{round(s['approval_rate'] * 100)}%" if s["approval_rate"] is not None else "n/a"

        return (
            f"🧠 *Self-Learning Loop Calibration*\n"
            f"• *Draft Approval Rate:* `{rate}` ({s['approvals_count']} approved / {s['rejections_count']} rejected)\n"
            f"• *Top Hooks:* {hook_str}\n"
            f"• *Preferred Length:* `{s['preferred_length_band'] or 'optimal (800-1400)'}`\n"
            f"• *Career Affinity:* {cat_str}\n"
            f"• *Model Health:* {model_str}"
        )
