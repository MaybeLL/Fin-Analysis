# Repository Guidelines

## Project Structure & Module Organization
- `fin_analysis/` is the Python package; it is the single source of truth:
  - Entry point: `cli.py` (argparse, JSON to stdout). Keep it thin; put no business rules here.
  - Queries, one module per kind of data: `quotes.py`, `fundamentals.py`, `earnings.py`, `history.py`, `news.py`
  - Shared: `context.py` (config, db, API keys), `caching.py` (cache-then-fetch, stale fallback), `profiles.py` (company name, currency), `errors.py` (`FinAnalysisError` with a stable `code`; messages must never contain API keys), `keys.py` (key resolution, .env loader, persistence), `paths.py` (locations under `~/.fin-analysis`, override via `FIN_ANALYSIS_HOME`)
  - `core/`: `finnhub.py` and `alpha_vantage.py` (provider clients), `http.py`, `collector.py` (fetch, score, store news), `relevance.py` (does an article mention the company; applied when reading), `analyzer.py` and `lexicon.py` (sentiment), `db.py` (SQLite, migrations via `user_version`, times in UTC)
- To add a kind of data: add a `fetch_*` function in `core/finnhub.py` or `core/alpha_vantage.py`, a query module that uses `fetch_cached`, then register it in `cli.py` and describe it in `fin_analysis/skills/fin-analysis/SKILL.md` (bundled in the wheel, installed by `fin-analysis install-skill` via `skill.py`).
- Provider figures can be ambiguous (currency, share class, bank revenue). Withhold them as null and explain in `warnings` rather than passing them on.
- API keys resolve with precedence **env / `.env` > sqlite `settings` table > `config.json`** (`keys.resolve_all`). `fin-analysis init` stores keys in sqlite (and, with `--env`, a project-root `.env`); `collect` also prompts on first run when a TTY is present. Non-TTY invocations never block on input.
- Packaging is via `pyproject.toml` (hatchling). Core deps are light (`requests`, `textblob`); FinBERT/torch live behind the optional `[finbert]` extra.

## Build, Test, and Development Commands
- `uv pip install -e .` (or `pip install -e .`) installs the package; `fin-analysis` then runs from PATH.
- `fin-analysis analyze "<text>"`, `fin-analysis report AAPL --days 7`, `fin-analysis collect --symbols AAPL TSLA`.
- `uv build` produces wheel + sdist in `dist/`; `uv publish` (or `twine upload`) releases to PyPI.

## Coding Style & Naming Conventions
- Code supports Python 3.10+ (`pyproject.toml`); follow PEP 8 with 4-space indents, snake_case for functions, CapWords for GUI classes, and descriptive module-level constants (e.g., `DEFAULT_INTERVAL_HOURS`).
- Keep docstrings bilingual only when user-facing strings require it; config keys must match `config.json` casing to keep JSON parsing stable.
- Keep the lightweight heuristic analyzer in `fin_analysis/core/analyzer.py` and gate FinBERT imports behind the `analysisMethod` switch to avoid unnecessary startup cost.

## Testing Guidelines
- Run `uv run python -m unittest discover -s tests -v`; service and CLI tests use `tests/support.py`, which mocks providers and isolates `FIN_ANALYSIS_HOME`.
- A failed fetch must never look like "no news": providers raise `FinAnalysisError`, and an empty list means the provider had none.
- Use `python test_finbert.py` to sanity-check fallback and FinBERT paths.
- When adding sources, prefer small, direct tests; avoid introducing heavy frameworks unless necessary.
- For DB-affecting checks, point to a temp DB to keep `stock_news.db` clean.

## Commit & Pull Request Guidelines
- Follow the existing imperative style (`Fix FinBERT PyYAML metadata issue`); keep the subject <72 characters and describe scope/details in the body if needed.
- Each PR should link the motivating issue, note config or schema changes, and attach screenshots/GIFs when UI widgets (e.g., the news table) change.
- Document any new CLI flags, config keys, or build steps directly in README.md so downstream agents packaging the `.app` do not regress.
