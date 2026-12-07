"""Unit tests for the Self-Learning Intelligence & Calibration Engine."""
from __future__ import annotations

import json
import shutil
import tempfile
import unittest
from pathlib import Path

import lib.database
import lib.self_learning
from lib.self_learning import SelfLearningEngine


class TestSelfLearningEngine(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp(prefix="fp_lrn_test_"))
        self.orig_db = lib.database.DB_PATH
        self.orig_drafts = lib.database.DRAFTS_JSON
        self.orig_opps = lib.database.OPPS_JSON
        self.orig_profile = lib.self_learning.PROFILE_JSON

        lib.database.DB_PATH = self.tmp / "learning.db"
        lib.database.DRAFTS_JSON = self.tmp / "drafts.json"
        lib.database.OPPS_JSON = self.tmp / "opps.json"
        lib.self_learning.PROFILE_JSON = self.tmp / "self_learning_profile.json"
        lib.database.init_database()
        self.engine = SelfLearningEngine(profile_path=lib.self_learning.PROFILE_JSON)

    def tearDown(self):
        lib.database.DB_PATH = self.orig_db
        lib.database.DRAFTS_JSON = self.orig_drafts
        lib.database.OPPS_JSON = self.orig_opps
        lib.self_learning.PROFILE_JSON = self.orig_profile
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_bandit_learns_from_approvals_and_rejections(self):
        # Train F02 positively and F09 negatively
        for i in range(4):
            self.engine.record_draft_outcome(
                {
                    "id": f"d_win_{i}",
                    "topic": f"Agentic team scale {i}",
                    "hook_formula": "F02 R.I.P. Category Obituary",
                    "angle": "Distribution Flywheels",
                    "content": "A" * 1050,
                },
                "published",
                engagement={"likes": 45, "comments": 12, "shares": 5},
            )
        for i in range(4):
            self.engine.record_draft_outcome(
                {
                    "id": f"d_lose_{i}",
                    "topic": f"Generic mindset post {i}",
                    "hook_formula": "F09 The Silent Killer",
                    "angle": "Motivation",
                    "content": "B" * 2600,
                },
                "rejected",
            )

        candidates = [
            {"topic": "Generic mindset traps for leaders", "hook_formula": "F09 The Silent Killer", "angle": "Motivation"},
            {"topic": "Why SQLite WAL beats distributed locks for edge agents", "hook_formula": "F02 R.I.P. Category Obituary", "angle": "Distribution Flywheels"},
        ]
        chosen = self.engine.select_topic_and_hook(candidates)
        self.assertEqual(chosen["normalized_hook"], "F02")

        guidance = self.engine.build_prompt_guidance()
        self.assertIn("F02", guidance)
        self.assertIn("F09", guidance)
        self.assertIn("optimal (800-1400)", guidance)

    def test_topic_novelty_cooldown_avoids_repeat(self):
        self.engine.record_draft_outcome(
            {
                "id": "d_prev",
                "topic": "Why SQLite WAL outperforms distributed locks for edge agents",
                "hook_formula": "F02",
                "angle": "Systems",
                "content": "X" * 1000,
            },
            "approved",
        )
        candidates = [
            {"topic": "Why SQLite WAL outperforms distributed locks for edge agents", "hook_formula": "F02", "angle": "Systems"},
            {"topic": "Zero-downtime Netlify Blobs migrations for serverless AI workflows", "hook_formula": "F04", "angle": "Cloud Edge"},
        ]
        chosen = self.engine.select_topic_and_hook(candidates)
        self.assertIn("Netlify Blobs", chosen["topic"])

    def test_model_and_feed_reliability_ranking(self):
        self.engine.record_model_outcome("gemini-dead-model", False, status_code=404, error="not found")
        self.engine.record_model_outcome("gemini-dead-model", False, status_code=404, error="not found")
        self.engine.record_model_outcome("gemini-3.8-flash", True, latency_ms=420.0, status_code=200)
        self.engine.record_model_outcome("gemini-3.8-flash", True, latency_ms=390.0, status_code=200)

        ranked = self.engine.ranked_models(["gemini-dead-model", "gemini-3.8-flash", "gemini-3.6-flash"])
        self.assertEqual(ranked[0], "gemini-3.8-flash")
        self.assertEqual(ranked[-1], "gemini-dead-model")

        self.engine.record_feed_outcome("broken_feed", False, error="HTTP 403")
        self.engine.record_feed_outcome("broken_feed", False, error="HTTP 403")
        self.engine.record_feed_outcome("hacker_news_best", True, items_count=5, latency_ms=150.0)
        feeds = self.engine.ranked_feeds({"broken_feed": "https://bad.invalid", "hacker_news_best": "https://hn.invalid"})
        self.assertEqual(feeds[0][0], "hacker_news_best")

    def test_opportunity_reranking_from_decisions(self):
        for i in range(3):
            self.engine.record_opportunity_outcome(
                {
                    "id": f"opp_good_{i}",
                    "category": "Frontier AI Fellowship",
                    "location": "Remote / San Francisco",
                    "matching_skills": ["Red-Teaming", "LLM Alignment"],
                },
                "interviewing",
            )
            self.engine.record_opportunity_outcome(
                {
                    "id": f"opp_bad_{i}",
                    "category": "Legacy ERP",
                    "location": "On-Site Only",
                    "matching_skills": ["COBOL"],
                },
                "reject_job",
            )

        opps = [
            {"id": "1", "title": "ERP Dev", "category": "Legacy ERP", "location": "On-Site Only", "match_score": 92, "matching_skills": ["COBOL"]},
            {"id": "2", "title": "Safety Fellow", "category": "Frontier AI Fellowship", "location": "Remote / San Francisco", "match_score": 90, "matching_skills": ["Red-Teaming"]},
        ]
        reranked = self.engine.rerank_opportunities(opps)
        self.assertEqual(reranked[0]["id"], "2")
        self.assertGreater(reranked[0]["learned_delta"], 0)
        self.assertLess(reranked[1]["learned_delta"], 0)

    def test_bootstrap_idempotency_and_profile_export(self):
        drafts = [
            {"id": "b1", "topic": "T1", "hook_formula": "F04", "angle": "A1", "content": "Z" * 950, "status": "approved"},
            {"id": "b2", "topic": "T2", "hook_formula": "F08", "angle": "A2", "content": "Z" * 950, "status": "rejected"},
        ]
        opps = [{"id": "o1", "category": "Research", "status": "Interviewing", "matching_skills": ["Python"]}]

        first = self.engine.bootstrap_from_history(drafts=drafts, opps=opps)
        second = self.engine.bootstrap_from_history(drafts=drafts, opps=opps)
        self.assertEqual(first["drafts_ingested"], 2)
        self.assertEqual(first["opportunities_ingested"], 1)
        self.assertEqual(second["drafts_ingested"], 0)
        self.assertEqual(second["opportunities_ingested"], 0)

        self.assertTrue(lib.self_learning.PROFILE_JSON.exists())
        loaded = json.loads(lib.self_learning.PROFILE_JSON.read_text(encoding="utf-8"))
        self.assertEqual(loaded["summary"]["approvals_count"], 1)
        self.assertEqual(loaded["summary"]["rejections_count"], 1)

    def test_draft_metrics_and_rejected_topics_survive_other_domain_events(self):
        self.engine.record_draft_outcome(
            {"id": "d_keep_ok", "topic": "Kept Approved Post", "hook_formula": "F02", "content": "A" * 1000},
            "approved",
        )
        self.engine.record_draft_outcome(
            {"id": "d_keep_rej", "topic": "Rejected Fluff Topic", "hook_formula": "F09", "content": "B" * 1000},
            "rejected",
        )
        for i in range(15):
            self.engine.record_opportunity_outcome(
                {
                    "id": f"opp_flood_{i}",
                    "category": "AI Fellowship",
                    "location": "Remote",
                    "matching_skills": ["Python", "Eval", "Safety", "Linux", "Docker"],
                },
                "approve_job",
            )

        report = self.engine.get_insights_report()
        self.assertEqual(report["summary"]["approvals_count"], 1)
        self.assertEqual(report["summary"]["rejections_count"], 1)
        self.assertIn("Rejected Fluff Topic", report["prompt_guidance"])


if __name__ == "__main__":
    unittest.main()
