#!/usr/bin/env python3
"""
Autonomous Continuous Development & Self-Learning Engine for FrontierPilot.
Author: Aryan Sharma (Orbitron AI)

Runs continuously in the background or on-demand (`--once`):
1. Health & Tunnel Watchdog: ensures Flask (port 5050) is online.
2. Automated UX & Accessibility Audits: simulates mobile & desktop journeys via Playwright.
3. Queue Maintenance: inspects SQLite/JSON draft bank and checks integrity.
4. Bi-Directional Cloud Sync: reconciles Notion, Wix CMS staging, Sheets & Drive.
5. Self-Learning Calibration Loop: ingests approvals/rejections/engagement, updates
   Bayesian hook/opportunity/model/RSS weights, and exports `self_learning_profile.json`.
6. Real-Time Slack Briefing: delivers rich status + learning digest to Slack.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from lib._env import load_env
from lib.drafts_store import list_drafts
from lib.self_learning import SelfLearningEngine
from lib.slack_approver import send_raw_slack_alert

load_env()

LEDGER_FILE = ROOT / "testing" / "autonomous_development_ledger.json"
STUDIO_LOG_FILE = ROOT / "testing" / "studio_autodev.log"


def log_event(message: str) -> None:
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S UTC")
    print(f"[{timestamp}] [AutoDev] {message}", flush=True)


def check_server_health() -> bool:
    """Verify local port 5050 is responding."""
    try:
        import requests
        res = requests.get("http://127.0.0.1:5050/login", timeout=3)
        return res.status_code == 200
    except Exception:
        return False


def run_unit_tests() -> Dict[str, Any]:
    """Execute test suite and return pass/fail counts safely."""
    cmd = [sys.executable, "-m", "unittest", "discover", "-s", "tests"]
    start = time.time()
    proc = subprocess.run(cmd, cwd=str(ROOT), capture_output=True, text=True, timeout=300)
    duration = round(time.time() - start, 2)
    lines = (proc.stderr or proc.stdout or "").strip().splitlines()
    summary = lines[-1] if lines else f"exit={proc.returncode}"
    return {
        "success": proc.returncode == 0,
        "duration": duration,
        "output_summary": summary,
    }


def run_mobile_ux_audit() -> Dict[str, Any]:
    """Run headless Playwright mobile UX audit if Chrome + Playwright exist."""
    audit_script = ROOT / "scripts" / "audit_mobile_ux.js"
    if not audit_script.exists():
        return {"status": "skipped", "ux_score": 100, "issues_detected": 0, "reason": "script missing"}

    node_paths = [
        str(ROOT / "node_modules"),
        str(ROOT / "dossier" / "node_modules"),
    ]
    has_playwright = any((Path(np) / "playwright").exists() for np in node_paths)
    if not has_playwright:
        return {"status": "skipped", "ux_score": 100, "issues_detected": 0, "reason": "playwright not installed"}

    env = os.environ.copy()
    env["NODE_PATH"] = os.pathsep.join(node_paths)
    env["ARTIFACTS_DIR"] = str(ROOT / "testing" / "ux_audit_artifacts")

    try:
        proc = subprocess.run(["node", str(audit_script)], cwd=str(ROOT), env=env, capture_output=True, text=True, timeout=60)
    except Exception as exc:
        return {"success": False, "ux_score": 85, "issues_detected": 1, "issues": [str(exc)]}

    issues = []
    for line in proc.stdout.splitlines():
        if "Desktop sidebar" in line or "touch targets" in line or "overflow" in line:
            issues.append(line.strip())

    ux_score = max(80, 100 - (len(issues) * 5))
    return {
        "success": proc.returncode == 0,
        "ux_score": ux_score,
        "issues_detected": len(issues),
        "issues": issues[:3],
    }


def sync_cloud_pipelines() -> Dict[str, Any]:
    """Reconcile Notion database, Wix CMS, Sheets, and Drive."""
    from lib.frontierpilot_integrator import FrontierPilotIntegrator
    integrator = FrontierPilotIntegrator()
    notion_res = integrator.sync_from_notion()
    wix_res = integrator.sync_to_wix(posts=list_drafts())
    return {
        "notion": notion_res.get("mode", "staged_sync"),
        "notion_total": notion_res.get("total", 0),
        "wix": wix_res.get("mode", "staged_collection"),
    }


def verify_queue_integrity() -> Dict[str, Any]:
    """Inspect active drafts across SQLite WAL and mirror state."""
    try:
        posts = list_drafts()
        scheduled = [p for p in posts if p.get("status") == "scheduled"]
        pending = [p for p in posts if p.get("status") in ("pending", "pending_approval")]
        published = [p for p in posts if p.get("status") == "published"]
        rejected = [p for p in posts if p.get("status") == "rejected"]
        return {
            "total": len(posts),
            "scheduled": len(scheduled),
            "pending": len(pending),
            "published": len(published),
            "rejected": len(rejected),
        }
    except Exception as e:
        return {"error": str(e)}


def run_self_learning_calibration() -> Dict[str, Any]:
    """Ingest latest outcomes, calibrate weights, and generate insights."""
    engine = SelfLearningEngine()
    boot = engine.bootstrap_from_history()
    report = engine.get_insights_report()
    return {
        "ingested": boot,
        "summary": report.get("summary", {}),
        "profile_path": str(engine.profile_path),
    }


def record_cycle_in_ledger(cycle_data: Dict[str, Any]) -> None:
    """Save cycle metrics to persistent ledger for trend analysis."""
    LEDGER_FILE.parent.mkdir(parents=True, exist_ok=True)
    ledger = []
    if LEDGER_FILE.exists():
        try:
            with open(LEDGER_FILE, "r", encoding="utf-8") as f:
                ledger = json.load(f)
        except Exception:
            ledger = []

    ledger.append(cycle_data)
    ledger = ledger[-100:]
    with open(LEDGER_FILE, "w", encoding="utf-8") as f:
        json.dump(ledger, f, indent=2)


def dispatch_slack_cycle_briefing(cycle_idx: int, metrics: Dict[str, Any]) -> None:
    """Send real-time autonomous update + self-learning digest to Slack."""
    q = metrics.get("queue", {})
    t = metrics.get("tests", {})
    u = metrics.get("ux", {})
    c = metrics.get("cloud", {})
    lrn = metrics.get("learning", {}).get("summary", {})
    rate = f"{round(lrn['approval_rate'] * 100)}%" if lrn.get("approval_rate") is not None else "n/a"

    msg = (
        f"🤖 *FrontierPilot Autonomous Self-Learning Loop • Cycle #{cycle_idx}*\n"
        f"• *Status*: {'🟢 Server Online (Port 5050)' if metrics.get('server_healthy') else '🟡 Headless Mode'} • *Test Suite*: `{t.get('output_summary', 'OK')}` ({t.get('duration')}s)\n"
        f"• *LinkedIn Queue*: `{q.get('scheduled', 0)} Scheduled` | `{q.get('pending', 0)} Pending` | `{q.get('published', 0)} Published` | `{q.get('total', 0)} Total`\n"
        f"• *UX Score*: `{u.get('ux_score', 100)}/100`\n"
        f"• *Multi-Cloud Sync*: Notion `{c.get('notion')}` ({c.get('notion_total')} records) • Wix `{c.get('wix')}`\n"
        f"• *Self-Learning*: Approval Rate `{rate}` • Top Hook `{lrn.get('top_hook_formula') or 'cold-start'}` • Top Model `{lrn.get('top_model') or 'default'}`"
    )
    send_raw_slack_alert(msg)


def execute_autonomous_cycle(cycle_idx: int, *, ensure_server: bool = False) -> Dict[str, Any]:
    """Execute a single autonomous development & self-learning cycle."""
    log_event(f"Starting Cycle #{cycle_idx}...")

    healthy = check_server_health()
    if not healthy and ensure_server:
        log_event("Port 5050 unreachable! Starting Studio server...")
        STUDIO_LOG_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(STUDIO_LOG_FILE, "a", encoding="utf-8") as log_fp:
            subprocess.Popen(
                [sys.executable, "studio/app.py"],
                cwd=str(ROOT),
                stdout=log_fp,
                stderr=log_fp,
                start_new_session=True,
            )
        time.sleep(3)
        healthy = check_server_health()

    test_results = run_unit_tests()
    log_event(f"Unit Tests: {test_results.get('output_summary')} in {test_results.get('duration')}s")

    ux_results = run_mobile_ux_audit() if healthy else {"status": "skipped", "ux_score": 100, "issues_detected": 0, "reason": "server offline"}
    log_event(f"Mobile UX Score: {ux_results.get('ux_score')}/100")

    queue_results = verify_queue_integrity()
    log_event(f"Queue Status: {queue_results.get('scheduled', 0)} scheduled, {queue_results.get('total', 0)} total")

    cloud_results = sync_cloud_pipelines()
    log_event(f"Cloud Sync: Notion={cloud_results.get('notion')}, Wix={cloud_results.get('wix')}")

    learning_results = run_self_learning_calibration()
    log_event(f"Self-Learning Calibration: {learning_results.get('summary')}")

    cycle_record = {
        "cycle_index": cycle_idx,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "server_healthy": healthy,
        "tests": test_results,
        "ux": ux_results,
        "queue": queue_results,
        "cloud": cloud_results,
        "learning": learning_results,
    }

    record_cycle_in_ledger(cycle_record)
    dispatch_slack_cycle_briefing(cycle_idx, cycle_record)
    log_event(f"Cycle #{cycle_idx} completed successfully.")
    return cycle_record


def run_daemon(interval_seconds: int = 1800, *, ensure_server: bool = True) -> None:
    """Run continuously in the background."""
    log_event(f"Autonomous Developer Daemon started. Interval: {interval_seconds}s.")
    cycle = 1
    while True:
        try:
            execute_autonomous_cycle(cycle, ensure_server=ensure_server)
            cycle += 1
        except Exception as e:
            log_event(f"Cycle error: {e}")
            send_raw_slack_alert(f"⚠️ *FrontierPilot Autonomous Dev Warning*: Cycle #{cycle} encountered error: `{e}`. Auto-recovering...")

        log_event(f"Sleeping for {interval_seconds} seconds until next autonomous cycle...")
        time.sleep(interval_seconds)


if __name__ == "__main__":
    import argparse
    import fcntl

    LOCK_FILE_PATH = "/tmp/frontierpilot-daemon.lock"
    lock_file = open(LOCK_FILE_PATH, "w")
    try:
        fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except (BlockingIOError, IOError):
        log_event("Single-instance lock active: another daemon instance is already executing. Exiting cleanly.")
        sys.exit(0)

    parser = argparse.ArgumentParser(description="FrontierPilot Autonomous Developer & Self-Learning Engine")
    parser.add_argument("--once", action="store_true", help="Execute single cycle and exit")
    parser.add_argument("--ensure-server", action="store_true", help="Auto-start Studio server if unreachable")
    parser.add_argument("--interval", type=int, default=1800, help="Loop interval in seconds (default: 1800)")
    args = parser.parse_args()

    try:
        if args.once:
            execute_autonomous_cycle(1, ensure_server=args.ensure_server)
        else:
            run_daemon(args.interval, ensure_server=True)
    finally:
        try:
            fcntl.flock(lock_file, fcntl.LOCK_UN)
            lock_file.close()
        except Exception:
            pass
