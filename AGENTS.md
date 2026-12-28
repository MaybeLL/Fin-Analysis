# Repository Guidelines

## Project Structure & Module Organization
- `fin_analysis/` is the Python package; it is the single source of truth:
  - `fin_analysis/cli.py` (argparse CLI entry point, `fin-analysis` console script — JSON to stdout)
  - `fin_analysis/mcp_server.py` (MCP server over stdio, exposed via `fin-analysis serve`; thin wrapper over `service.py`)
  - `fin_analysis/errors.py` (`FinAnalysisError` with stable `code`; messages must never contain API keys)
  - `fin_analysis/core/analyzer.py` (sentiment logic, FinBERT + lightweight; word lists in `core/lexicon.py`)
  - `fin_analysis/core/collector.py` (fetch, score, store, per-provider status and freshness; HTTP clients and paging in `core/providers.py`)
  - `fin_analysis/core/relevance.py` (does an article mention the company; applied when reading, so rule changes affect stored news)
  - `fin_analysis/core/db.py` (SQLite access and schema migration via `user_version`; times stored as UTC)
  - `fin_analysis/service.py` (high-level orchestration)
  - `fin_analysis/paths.py` (data/config/cache locations under `~/.fin-analysis`, override via `FIN_ANALYSIS_HOME`)
  - `fin_analysis/keys.py` (API-key resolution + .env loader + sqlite/.env persistence)
- API keys resolve with precedence **env / `.env` > sqlite `settings` table > `config.json`** (`keys.resolve_all`). `fin-analysis init` stores keys in sqlite (and, with `--env`, a project-root `.env`); `collect` also prompts on first run when a TTY is present. Non-TTY invocations never block on input.
- `stock_news_analyzer.py` is a thin backwards-compat shim delegating to `fin_analysis.cli`.
- Packaging is via `pyproject.toml` (hatchling). Core deps are light (`mcp`, `requests`, `textblob`, `schedule`); FinBERT/torch live behind the optional `[finbert]` extra.

## Build, Test, and Development Commands
- `uv pip install -e .` (or `pip install -e .`) installs the package; `fin-analysis` then runs from PATH.
- `fin-analysis analyze "<text>"`, `fin-analysis report AAPL --days 7`, `fin-analysis collect --symbols AAPL TSLA`.
- `uv build` produces wheel + sdist in `dist/`; `uv publish` (or `twine upload`) releases to PyPI.

## Coding Style & Naming Conventions
- Code supports Python 3.11+ (`pyproject.toml`); follow PEP 8 with 4-space indents, snake_case for functions, CapWords for GUI classes, and descriptive module-level constants (e.g., `DEFAULT_INTERVAL_HOURS`).
- Keep docstrings bilingual only when user-facing strings require it; config keys must match `config.json` casing to keep JSON parsing stable.
- Keep the lightweight heuristic analyzer in `fin_analysis/core/analyzer.py` and gate FinBERT imports behind the `analysisMethod` switch to avoid unnecessary startup cost.

## Testing Guidelines
- Run `uv run python -m unittest discover -s tests -v`; service/MCP tests use `tests/support.py`, which mocks providers and isolates `FIN_ANALYSIS_HOME`.
- A failed fetch must never look like "no news": providers raise `FinAnalysisError`, and an empty list means the provider had none.
- Use `python test_finbert.py` to sanity-check fallback and FinBERT paths.
- When adding sources/schedulers, prefer small, direct tests; avoid introducing heavy frameworks unless necessary.
- For DB-affecting checks, point to a temp DB to keep `stock_news.db` clean.

## Commit & Pull Request Guidelines
- Follow the existing imperative style (`Fix FinBERT PyYAML metadata issue`); keep the subject <72 characters and describe scope/details in the body if needed.
- Each PR should link the motivating issue, note config or schema changes, and attach screenshots/GIFs when UI widgets (e.g., the news table) change.
- Document any new CLI flags, config keys, or build steps directly in README.md so downstream agents packaging the `.app` do not regress.
