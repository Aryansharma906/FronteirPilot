"""Autonomous Research Ingestion & Trend Scraping Engine.

Scrapes and synthesizes daily signals across:
1. Hacker News & Product Hunt (Tech launches, AI architecture trends)
2. World Economic Forum & Harvard Business Review (Macro & leadership)
3. Retail Dive & Psychology Today (D2C economics & team psychology)
4. Creator Intelligence (Raj Shamani, Vaibhav Sisinty, Iman Gadzhi)

Records feed reliability into SelfLearningEngine so failing feeds are
automatically down-ranked rather than injecting synthetic error titles.
"""
from __future__ import annotations

import html
import json
import re
import time
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
RESEARCH_CACHE = ROOT / "testing" / "trend_signals.json"


RSS_FEEDS = {
    "hacker_news_best": "https://news.ycombinator.com/bestrss",
    "product_hunt": "https://www.producthunt.com/feed",
    "weforum_economy": "https://www.weforum.org/agenda/feed/economy",
    "hbr_management": "https://feeds.hbr.org/harvardbusiness",
    "retail_dive": "https://www.retaildive.com/feeds/news/",
    "psychology_today_work": "https://www.psychologytoday.com/us/blog/feed",
}

TOXIC_CONTENT_EXCLUSIONS = [
    "election", "campaign", "ballot", "vote", "voter", "democrat", "republican", "parliament",
    "biden", "trump", "modi", "putin", "netanyahu", "scandal", "racism", "hate", "extremist",
    "religious conflict", "riot", "insurrection", "sexual misconduct", "lawsuit", "indictment",
    "genocide", "civil unrest"
]


def _clean_text(raw: str, max_len: int = 200) -> str:
    stripped = re.sub(r"<[^>]+>", "", html.unescape(raw or ""))
    return " ".join(stripped.split())[:max_len]


def fetch_rss_headlines(
    url: str,
    limit: int = 5,
    *,
    source_name: Optional[str] = None,
) -> list[dict[str, str]]:
    """Fetch recent headlines from an RSS or Atom feed. Returns [] on network/parse error."""
    headers = {"User-Agent": "FrontierPilot-TrendRadar/2.0 (Mozilla/5.0)"}
    items: list[dict[str, str]] = []
    t0 = time.time()
    ok = False
    err_msg = ""

    try:
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=8) as resp:
            content = resp.read()
            root = ET.fromstring(content)
            for item in root.findall(".//item")[:limit * 3]:
                title = _clean_text(item.findtext("title") or "", 180)
                link = (item.findtext("link") or "").strip()
                clean_desc = _clean_text(item.findtext("description") or "", 200)
                text_to_check = f"{title} {clean_desc}".lower()
                if any(bad_word in text_to_check for bad_word in TOXIC_CONTENT_EXCLUSIONS):
                    continue
                if title:
                    items.append({"title": title, "link": link, "snippet": clean_desc})
                if len(items) >= limit:
                    break
            if not items:
                ns = {"atom": "http://www.w3.org/2005/Atom"}
                for entry in root.findall(".//atom:entry", ns)[:limit * 3]:
                    title = _clean_text(entry.findtext("atom:title", namespaces=ns) or "", 180)
                    link_elem = entry.find("atom:link", namespaces=ns)
                    link = link_elem.attrib.get("href", "") if link_elem is not None else ""
                    summary = _clean_text(entry.findtext("atom:summary", namespaces=ns) or "", 200)
                    text_to_check = f"{title} {summary}".lower()
                    if any(bad_word in text_to_check for bad_word in TOXIC_CONTENT_EXCLUSIONS):
                        continue
                    if title:
                        items.append({"title": title, "link": link, "snippet": summary})
                    if len(items) >= limit:
                        break
        ok = True
    except Exception as e:
        err_msg = str(e)

    if source_name:
        try:
            from lib.self_learning import SelfLearningEngine
            SelfLearningEngine().record_feed_outcome(
                source_name,
                ok,
                items_count=len(items),
                latency_ms=round((time.time() - t0) * 1000, 1),
                error=err_msg or None,
            )
        except Exception:
            pass

    return items


def collect_daily_intelligence() -> dict[str, Any]:
    """Aggregate signals from global tech, economics, and creator engines."""
    signals: dict[str, Any] = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "sources": {},
        "feed_health": {},
        "curated_topics": [],
    }

    try:
        from lib.self_learning import SelfLearningEngine
        ordered_feeds = SelfLearningEngine().ranked_feeds(RSS_FEEDS)
    except Exception:
        ordered_feeds = list(RSS_FEEDS.items())

    for source_name, feed_url in ordered_feeds:
        headlines = fetch_rss_headlines(feed_url, limit=3, source_name=source_name)
        signals["sources"][source_name] = headlines
        signals["feed_health"][source_name] = "ok" if headlines else "unavailable"

    creator_frameworks = [
        {
            "creator": "Raj Shamani (House of X / Figuring Out)",
            "framework": "1-5-15 Content Supply Chain & D2C Margin Reality",
            "angle": "Unit economics, founder burn rates, and building real consumer moats over vanity traction.",
        },
        {
            "creator": "Vaibhav Sisinty (GrowthSchool)",
            "framework": "Growth Loops & AI Generalist Swarms",
            "angle": "Why 2-person agentic pods dismantle traditional agencies; moving from manual prompting to autonomous workflow loops.",
        },
        {
            "creator": "Iman Gadzhi & Modern Agency Operators",
            "framework": "The Death of Billable Retainers",
            "angle": "Repricing software vs service; how software-enabled agencies capture 80% margins while hourly shops bleed.",
        },
    ]
    signals["creator_frameworks"] = creator_frameworks

    RESEARCH_CACHE.parent.mkdir(parents=True, exist_ok=True)
    with open(RESEARCH_CACHE, "w", encoding="utf-8") as f:
        json.dump(signals, f, indent=2)

    return signals


def synthesize_daily_post_topics(signals: dict[str, Any]) -> list[dict[str, str]]:
    """Synthesize live signals into multi-domain LinkedIn topics matching Aryan's Tri-Voice."""
    topics: list[dict[str, str]] = []
    sources = signals.get("sources", {})

    # Domain 1: Systems & Engineering Architecture
    hn_items = [i for i in sources.get("hacker_news_best", []) if i.get("title")]
    if hn_items:
        topics.append({
            "topic": f"Systems Architecture: What '{hn_items[0]['title'][:52]}' Teaches Us About Scale",
            "hook_formula": "F04 Time-Anchor Confession",
            "angle": "Systems Engineering & Real Production Trade-offs",
            "source_url": hn_items[0].get("link", ""),
        })
    else:
        topics.append({
            "topic": "Why SQLite WAL and Deterministic State Machines Outperform Brittle Cloud Microservices",
            "hook_formula": "F04 Time-Anchor Confession",
            "angle": "Systems Engineering & Real Production Trade-offs",
        })

    # Domain 2: Business Economics & Unit Margins
    retail_items = [i for i in sources.get("retail_dive", []) if i.get("title")]
    if retail_items:
        topics.append({
            "topic": f"The Margin Reality Behind Modern Distribution: {retail_items[0]['title'][:45]}",
            "hook_formula": "F18 False-Binary Dissolve",
            "angle": "Supply Chain Discipline & Unit Economics",
            "source_url": retail_items[0].get("link", ""),
        })
    else:
        topics.append({
            "topic": "The False Binary Between Building Product and Engineering Distribution",
            "hook_formula": "F18 False-Binary Dissolve",
            "angle": "Supply Chain Discipline & Unit Economics",
        })

    # Domain 3: Growth Loops & Lean Team Velocity
    ph_items = [i for i in sources.get("product_hunt", []) if i.get("title")]
    if ph_items:
        topics.append({
            "topic": f"Why 2-Person Agentic Teams Ship Faster Than 50-Person Agencies ({ph_items[0]['title'][:36]})",
            "hook_formula": "F02 R.I.P. Category Obituary",
            "angle": "Distribution Flywheels & Lean Output",
            "source_url": ph_items[0].get("link", ""),
        })
    else:
        topics.append({
            "topic": "R.I.P. to 50-Person Retainers: How 2-Person Agentic Teams Ship 4x Faster",
            "hook_formula": "F02 R.I.P. Category Obituary",
            "angle": "Distribution Flywheels & Lean Output",
        })

    # Domain 4: Operational Psychology & Focus
    psych_items = [i for i in sources.get("psychology_today_work", []) if i.get("title")]
    if psych_items:
        topics.append({
            "topic": f"The Cognitive Cost of Context-Switching: {psych_items[0]['title'][:45]}",
            "hook_formula": "F09 The Silent Killer",
            "angle": "Operational Psychology & Executive Stamina",
            "source_url": psych_items[0].get("link", ""),
        })
    else:
        topics.append({
            "topic": "The Silent Killer of Engineering Velocity: Unbounded Decision Fatigue",
            "hook_formula": "F09 The Silent Killer",
            "angle": "Operational Psychology & Executive Stamina",
        })

    # Domain 5: Global Economics & Infrastructure Moats
    wef_items = [i for i in sources.get("weforum_economy", []) if i.get("title")]
    if wef_items:
        topics.append({
            "topic": f"Infrastructure Shifts & Resilience: {wef_items[0]['title'][:45]}",
            "hook_formula": "F08 Contrarian Statistic",
            "angle": "Macroeconomic Trends & Modern Moats",
            "source_url": wef_items[0].get("link", ""),
        })
    else:
        topics.append({
            "topic": "Why Eval Gates and Red-Teaming Beat Prompt-Only Guardrails in Production LLMs",
            "hook_formula": "F17 Controlled A/B Anecdote",
            "angle": "LLM Safety & Evaluation Engineering",
        })

    # Domain 6: HBR / Engineering Leadership
    hbr_items = [i for i in sources.get("hbr_management", []) if i.get("title")]
    if hbr_items:
        topics.append({
            "topic": f"Engineering Leadership Signal: {hbr_items[0]['title'][:48]}",
            "hook_formula": "F01 Anaphora Ladder",
            "angle": "Technical Leadership & Systems Thinking",
            "source_url": hbr_items[0].get("link", ""),
        })

    return topics


if __name__ == "__main__":
    print("🌐 Crawling intelligence signals from Hacker News, Product Hunt, HBR, WEF, and Creator Engines...")
    data = collect_daily_intelligence()
    generated_topics = synthesize_daily_post_topics(data)
    healthy = sum(1 for v in data.get("feed_health", {}).values() if v == "ok")
    print(f"✅ Extracted {healthy}/{len(data['sources'])} live signal feeds.")
    print("🔥 Curated High-Leverage Topics for Aryan Sharma:")
    for i, t in enumerate(generated_topics, 1):
        print(f"  {i}. [{t['hook_formula']}] {t['topic']} ({t['angle']})")
