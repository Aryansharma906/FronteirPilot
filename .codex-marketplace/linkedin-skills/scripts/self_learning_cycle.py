#!/usr/bin/env python3
"""FrontierPilot Self-Learning Calibration & Feedback Ingestion Cycle.

Closes the operational loop across:
1. Historical & live draft approvals, edits, and rejections.
2. Live Publora post-status & Apify LinkedIn engagement signals (when configured).
3. Career opportunity affinity calibration & re-ranking.
4. Bidirectional sync with the 24/7 Netlify serverless store (/api/learning/*).
5. Slack reporting of updated Bayesian bandit insights.

Usage:
    python3 scripts/self_learning_cycle.py --all
    python3 scripts/self_learning_cycle.py --report --json
    python3 scripts/self_learning_cycle.py --bootstrap --rerank-jobs
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List

import requests

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from lib._env import load_env
from lib.drafts_store import list_drafts, update_draft_status
from lib.frontierpilot_integrator import FrontierPilotIntegrator
from lib.self_learning import SelfLearningEngine
from lib.slack_approver import send_raw_slack_alert


def ingest_publora_and_apify_feedback(engine: SelfLearningEngine) -> Dict[str, int]:
    """Check published/scheduled drafts against Publora and Apify when keys are configured."""
    stats = {"publora_updated": 0, "apify_engaged": 0}
    drafts = list_drafts()

    try:
        from lib import active_backend, PubloraClient
        if active_backend() == "publora":
            client = PubloraClient()
            for d in drafts:
                pid = d.get("publora_id")
                if not pid or d.get("status") != "scheduled":
                    continue
                if str(pid).startswith("urn:"):
                    continue
                try:
                    info = client.get_post(post_group_id=str(pid))
                    group = info.get("postGroup") or info
                    if group.get("status") == "published":
                        update_draft_status(d["id"], "published")
                        engine.record_draft_outcome(
                            d,
                            "published",
                            actor="publora_sync",
                            event_id=f"publora_live_{d['id']}",
                        )
                        stats["publora_updated"] += 1
                except Exception:
                    continue
    except Exception:
        pass

    if os.getenv("APIFY_TOKEN"):
        try:
            from lib import fetch_post
            for d in drafts:
                if d.get("status") != "published":
                    continue
                url = str(d.get("target_url") or "")
                if "linkedin.com/posts/" not in url and "linkedin.com/feed/update/" not in url:
                    continue
                post = fetch_post(url)
                if post:
                    engagement = {
                        "likes": int(post.get("numLikes") or 0),
                        "comments": int(post.get("numComments") or 0),
                        "shares": int(post.get("numShares") or 0),
                    }
                    engine.record_draft_outcome(
                        d,
                        "published",
                        actor="apify_engagement",
                        engagement=engagement,
                        event_id=f"apify_eng_{d['id']}_{engagement['likes']}_{engagement['comments']}",
                    )
                    stats["apify_engaged"] += 1
        except Exception:
            pass

    return stats


def sync_with_netlify(engine: SelfLearningEngine) -> Dict[str, Any]:
    """Pull remote drafts/decisions from Netlify and push updated learning weights."""
    base_url = (os.getenv("FRONTIERPILOT_URL") or os.getenv("STUDIO_URL") or "").strip().rstrip("/")
    token = (os.getenv("FRONTIER_MASTER_PIN") or os.getenv("HERMES_API_KEY") or "").strip()
    if not (base_url.startswith("https://") and token):
        return {"synced": False, "reason": "FRONTIERPILOT_URL or auth token unset"}

    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }
    pulled = 0
    try:
        r = requests.get(f"{base_url}/api/drafts", headers=headers, timeout=12)
        if r.ok:
            remote_drafts = r.json()
            if isinstance(remote_drafts, list):
                res = engine.bootstrap_from_history(drafts=remote_drafts, opps=[])
                pulled = res.get("drafts_ingested", 0)
    except Exception as exc:
        return {"synced": False, "error": str(exc)}

    pushed = False
    try:
        report = engine.get_insights_report()
        p = requests.post(
            f"{base_url}/api/learning/sync",
            headers=headers,
            json={"profile": report},
            timeout=12,
        )
        pushed = p.ok
    except Exception:
        pushed = False

    return {"synced": True, "pulled_remote_decisions": pulled, "pushed_profile": pushed}


def run_cycle(
    *,
    bootstrap: bool = True,
    ingest_engagement: bool = True,
    rerank_jobs: bool = True,
    sync_netlify: bool = False,
    notify_slack: bool = False,
) -> Dict[str, Any]:
    load_env()
    engine = SelfLearningEngine()
    summary: Dict[str, Any] = {}

    if bootstrap:
        summary["bootstrap"] = engine.bootstrap_from_history()

    if ingest_engagement:
        summary["engagement"] = ingest_publora_and_apify_feedback(engine)

    if rerank_jobs:
        integrator = FrontierPilotIntegrator()
        ranked = integrator.get_ranked_opportunities()
        integrator.save_opportunities(ranked)
        summary["reranked_opportunities"] = len(ranked)

    if sync_netlify:
        summary["netlify"] = sync_with_netlify(engine)

    profile_path = engine.export_profile()
    report = engine.get_insights_report()
    summary["profile_path"] = str(profile_path)
    summary["insights_summary"] = report.get("summary", {})

    if notify_slack:
        digest = engine.format_slack_learning_digest()
        summary["slack_sent"] = send_raw_slack_alert(digest)

    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="Run full self-learning calibration & sync cycle")
    parser.add_argument("--bootstrap", action="store_true", help="Ingest historical draft/opportunity outcomes")
    parser.add_argument("--ingest-engagement", action="store_true", help="Sync live Publora/Apify engagement signals")
    parser.add_argument("--rerank-jobs", action="store_true", help="Apply learned preferences to opportunity scores")
    parser.add_argument("--sync-netlify", action="store_true", help="Sync learning state with Netlify Blobs")
    parser.add_argument("--notify-slack", action="store_true", help="Send self-learning digest to Slack")
    parser.add_argument("--report", action="store_true", help="Print full self-learning insights report")
    parser.add_argument("--json", action="store_true", help="Output JSON")
    args = parser.parse_args()

    if not any([args.all, args.bootstrap, args.ingest_engagement, args.rerank_jobs, args.sync_netlify, args.notify_slack, args.report]):
        args.all = True

    if args.report and not args.all:
        load_env()
        engine = SelfLearningEngine()
        engine.bootstrap_from_history()
        report = engine.get_insights_report()
        if args.json:
            print(json.dumps(report, indent=2))
        else:
            print(engine.format_slack_learning_digest())
        return 0

    res = run_cycle(
        bootstrap=args.all or args.bootstrap,
        ingest_engagement=args.all or args.ingest_engagement,
        rerank_jobs=args.all or args.rerank_jobs,
        sync_netlify=args.all or args.sync_netlify,
        notify_slack=args.notify_slack or (args.all and bool(os.getenv("SLACK_WEBHOOK_URL"))),
    )
    if args.json:
        print(json.dumps(res, indent=2))
    else:
        print("🧠 Self-Learning Cycle Complete:")
        print(json.dumps(res, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
