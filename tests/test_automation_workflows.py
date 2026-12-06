"""Tests for automation workflows, bug fixes, security hardening, and daemon."""
from __future__ import annotations

import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import lib.database
import lib.drafts_store
import lib.self_learning
from lib.gemini_generator import _scrub_voice_blacklist, generate_post_with_gemini
from lib.slack_approver import build_slack_approval_blocks, get_studio_url, sign_tap_action
from lib.trend_scraper import fetch_rss_headlines, synthesize_daily_post_topics
from studio.app import app


class TestAutomationWorkflows(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="fp_auto_test_"))
        self.orig_db = lib.database.DB_PATH
        self.orig_drafts = lib.database.DRAFTS_JSON
        self.orig_opps = lib.database.OPPS_JSON
        self.orig_queue = lib.drafts_store.QUEUE_FILE
        self.orig_profile = lib.self_learning.PROFILE_JSON

        lib.database.DB_PATH = self.tmp / "auto.db"
        lib.database.DRAFTS_JSON = self.tmp / "drafts_queue.json"
        lib.database.OPPS_JSON = self.tmp / "opportunities_tracker.json"
        lib.drafts_store.QUEUE_FILE = lib.database.DRAFTS_JSON
        lib.self_learning.PROFILE_JSON = self.tmp / "self_learning_profile.json"
        lib.database.init_database()

        app.config["TESTING"] = True
        self.client = app.test_client()

    def tearDown(self):
        lib.database.DB_PATH = self.orig_db
        lib.database.DRAFTS_JSON = self.orig_drafts
        lib.database.OPPS_JSON = self.orig_opps
        lib.drafts_store.QUEUE_FILE = self.orig_queue
        lib.self_learning.PROFILE_JSON = self.orig_profile
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_trend_scraper_does_not_inject_fake_error_title(self):
        with patch("urllib.request.urlopen", side_effect=TimeoutError("network down")):
            items = fetch_rss_headlines("https://example.invalid/rss", source_name="hacker_news_best")
        self.assertEqual(items, [])
        topics = synthesize_daily_post_topics({"sources": {"hacker_news_best": items}})
        for t in topics:
            self.assertNotIn("The Evolution of High-Margin Business Models", t["topic"])

    def test_gemini_scrubber_strips_buzzwords_and_caps_em_dashes(self):
        raw = "We leverage robust frameworks—for seamless outcomes—and delve into paradigm—shifts."
        cleaned = _scrub_voice_blacklist(raw)
        for word in ("leverage", "robust", "seamless", "delve", "paradigm"):
            self.assertNotIn(word, cleaned.lower())
        self.assertLessEqual(cleaned.count("—"), 1)

    @patch("requests.post")
    def test_gemini_generator_skips_404_and_records_telemetry(self, mock_post):
        r404 = MagicMock(status_code=404, text="model not found")
        r200 = MagicMock(status_code=200)
        r200.json.return_value = {
            "candidates": [{
                "content": {
                    "parts": [{
                        "text": '```json\n{"topic":"Edge AI","hook_formula":"F02","angle":"Systems","content":"Real numbers beat buzzwords."}\n```'
                    }]
                }
            }]
        }
        mock_post.side_effect = [r404, r200]
        res = generate_post_with_gemini("Edge AI", api_key="dummy-key")
        self.assertIsNotNone(res)
        self.assertEqual(res["content"], "Real numbers beat buzzwords.")

        weights = {w["item_key"]: w for w in lib.database.db_get_learning_weights("gemini_model")}
        self.assertGreaterEqual(len(weights), 2)

    def test_delete_draft_endpoint_actually_deletes_from_sqlite(self):
        created = lib.drafts_store.create_draft(content="Draft to delete permanently.", topic="Delete Test")
        did = created["id"]
        self.assertIsNotNone(lib.drafts_store.get_draft(did))

        res = self.client.delete(f"/api/drafts/{did}")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.get_json().get("success"))
        self.assertIsNone(lib.drafts_store.get_draft(did))

        res_again = self.client.delete(f"/api/drafts/{did}")
        self.assertEqual(res_again.status_code, 404)

    def test_slack_auth_approve_requires_signature_or_pin_when_unauthenticated(self):
        app.config["TESTING"] = False
        app.testing = False
        try:
            res_req = self.client.post("/api/auth/request_slack_access")
            self.assertEqual(res_req.status_code, 200)
            req_id = res_req.get_json()["request_id"]

            # Unauthenticated call without sig or Bearer PIN must fail closed (401)
            res_unauth = self.client.get(f"/api/auth/approve_slack/{req_id}")
            self.assertEqual(res_unauth.status_code, 401)

            # Call with valid Bearer PIN must succeed
            from studio.app import FRONTIER_MASTER_PIN
            res_auth = self.client.get(
                f"/api/auth/approve_slack/{req_id}",
                headers={"Authorization": f"Bearer {FRONTIER_MASTER_PIN}"},
            )
            self.assertEqual(res_auth.status_code, 200)
            self.assertTrue(res_auth.get_json().get("success"))
        finally:
            app.config["TESTING"] = True
            app.testing = True

    def test_action_page_escapes_xss_in_topic(self):
        draft = lib.drafts_store.create_draft(
            content="Safe body",
            topic='<script>alert("xss")</script>',
        )
        res = self.client.get(f"/action/reject/{draft['id']}")
        self.assertEqual(res.status_code, 200)
        body = res.data.decode("utf-8")
        self.assertNotIn('<script>alert("xss")</script>', body)
        self.assertIn("&lt;script&gt;", body)

    def test_learning_endpoints_on_flask_studio(self):
        res_fb = self.client.post(
            "/api/learning/feedback",
            json={"kind": "draft", "entity_id": "x1", "outcome": "approved", "draft": {"id": "x1", "hook_formula": "F04", "content": "A" * 1000}},
        )
        self.assertEqual(res_fb.status_code, 200)
        res_ins = self.client.get("/api/learning/insights")
        self.assertEqual(res_ins.status_code, 200)
        data = res_ins.get_json()
        self.assertTrue(data["success"])
        self.assertEqual(data["summary"]["approvals_count"], 1)

    def test_slack_blocks_use_hmac_signed_netlify_urls_for_https_studio(self):
        with patch.dict(os.environ, {"STUDIO_URL": "https://frontierpilot-studio.netlify.app", "SLACK_SIGNING_SECRET": "test-secret-123"}, clear=False):
            self.assertEqual(get_studio_url(), "https://frontierpilot-studio.netlify.app")
            blocks = build_slack_approval_blocks({
                "id": "draft_abc",
                "topic": "Test",
                "hook_formula": "F02",
                "content": "Z" * 3500,
                "status": "pending_approval",
            })
            actions = [b for b in blocks if b.get("type") == "actions"][0]
            approve_btn = [e for e in actions["elements"] if e.get("action_id") == "approve_draft"][0]
            sig = sign_tap_action("draft_abc", "approve")
            self.assertIn(f"/api/drafts/draft_abc/approve-tap?sig={sig}", approve_btn["url"])

            content_block = blocks[3]
            self.assertLessEqual(len(content_block["text"]["text"]), 2900)

    def test_autonomous_daemon_cycle_and_self_learning_cli(self):
        import scripts.autonomous_dev_daemon as daemon
        import scripts.self_learning_cycle as slc

        orig_ledger = daemon.LEDGER_FILE
        daemon.LEDGER_FILE = self.tmp / "ledger.json"
        try:
            with patch.object(daemon, "check_server_health", return_value=False), \
                 patch.object(daemon, "run_unit_tests", return_value={"success": True, "duration": 1.0, "output_summary": "OK"}), \
                 patch.object(daemon, "sync_cloud_pipelines", return_value={"notion": "staged", "notion_total": 1, "wix": "staged"}), \
                 patch.object(daemon, "dispatch_slack_cycle_briefing"):
                record = daemon.execute_autonomous_cycle(1, ensure_server=False)
                self.assertIn("learning", record)
                self.assertTrue(daemon.LEDGER_FILE.exists())

            res = slc.run_cycle(bootstrap=True, ingest_engagement=False, rerank_jobs=False, sync_netlify=False, notify_slack=False)
            self.assertIn("profile_path", res)
            self.assertTrue(Path(res["profile_path"]).exists())
        finally:
            daemon.LEDGER_FILE = orig_ledger


if __name__ == "__main__":
    unittest.main()
