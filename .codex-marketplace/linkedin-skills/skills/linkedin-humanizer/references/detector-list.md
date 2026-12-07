# Supported AI Detectors — Endpoints, Keys & Accuracy Notes

Reference for `../sub-skills/detector-tester.md` and `../scripts/test_detectors.py`. The purpose of running multiple detectors is to measure **disagreement spread**, not to certify text as human or AI.

## API detectors (`run_parallel` in `test_detectors.py`)

Missing keys cause that detector to be omitted cleanly from the report. Copy `../scripts/detectors.env.example` to `.env` to configure any subset.

| Detector | Endpoint | Env var(s) & auth | Response mapping | Known quirks & issues |
|---|---|---|---|---|
| **GPTZero** | `POST https://api.gptzero.me/v2/predict/text` | `GPTZERO_API_KEY` (`x-api-key` header) | `documents[0].class_probabilities.ai` (`0–1` -> `%`) | High false positives on non-native English writing; unstable under 100–300 words. |
| **Originality.ai** | `POST https://api.originality.ai/api/v1/scan/ai` | `ORIGINALITY_API_KEY` (`X-OAI-API-KEY` header) | `score.ai` (`0–1` -> `%`) | Over-fires on formal/technical vocabulary (e.g., "robust") and edited prose; frequently diverges 30–50+ points from ZeroGPT. |
| **ZeroGPT** | `POST https://api.zerogpt.com/api/detect/detectText` | `ZEROGPT_API_KEY` (`ApiKey` header) | `data.fakePercentage` (already `0–100`) | Large score swings on short social posts; frequently conflicts with Originality.ai on identical text. |
| **Sapling** | `POST https://api.sapling.ai/api/v1/aidetect` | `SAPLING_API_KEY` (JSON `key` field) | `score` (`0–1` -> `%`) | Sensitive to repetitive phrasing and short text lengths; treat only as one data point in the spread. |
| **Copyleaks** | `POST https://id.copyleaks.com/v3/account/login/api` then `POST https://api.copyleaks.com/v2/writer-detector/{scan_id}/check` | `COPYLEAKS_API_KEY` + `COPYLEAKS_EMAIL` (Bearer token) | `summary.ai` | Docs and responses vary between `0–1` probabilities and `0–100` percentages; `test_detectors.py` normalizes (`raw * 100 if raw <= 1 else raw`) and rejects out-of-range values. |

## Manual fallback detectors (`--manual`)

Services without a public key flow in `test_detectors.py` prompt for manual web scores when `--manual` is passed:

- **Writer.com** (`https://writer.com/ai-content-detector/`)
- **Scribbr** (`https://www.scribbr.com/ai-detector/`)
- **QuillBot** (`https://quillbot.com/ai-content-detector`)
- **Hive Moderation** (`https://hivemoderation.com/ai-generated-content-detection`)

## Offline mode (`--demo`)

`python3 scripts/test_detectors.py --text "..." --demo` makes zero network calls and produces deterministic SHA-256-derived scores across GPTZero, Originality.ai, ZeroGPT, Sapling, and Copyleaks to demonstrate spread reporting.

## Why single detector scores fail

- **Stanford HAI / Liang et al. (2023, *Patterns* / Cell Press):** 7 detectors flagged **61.3%** of non-native English TOEFL essays as AI vs. 5.1% of US-born 8th-grade essays.
- **OpenAI Text Classifier shutdown (July 2023):** Retired by OpenAI after reaching ~26% true-positive accuracy.
- **Vanderbilt University Turnitin disablement:** Disabled institutional AI detection citing false-positive harm.
- **Newby v. Adelphi University (October 2025):** Federal court ordered an academic AI-cheating violation expunged when the sole basis was a detector score.
- **VUB IJEI (2026) & arXiv 2603.17522:** Prompt-style humanizers are still caught 92–95% of the time by trained classifiers, and light mechanical rewriting increases detectability. Detector scores on LinkedIn-length posts (100–300 words) are noise; use `../sub-skills/post-audit.md` instead.

## Related files

- `../scripts/test_detectors.py` — parallel runner, Copyleaks normalization, spread verdict (`CONSENSUS`, `MIXED`, `DIVERGENT`, `USELESS`)
- `../scripts/detectors.env.example` — API key template
- `../sub-skills/detector-tester.md` — disclosure and workflow
- `rules-explainer.md` — forensic / strict / aesthetic rule defense taxonomy
