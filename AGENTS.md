# Repository Guidelines

## Project Structure & Module Organization
- `fin_analysis/` is the Python package; it is the single source of truth:
  - `fin_analysis/cli.py` (argparse CLI entry point, `fin-analysis` console script — JSON to stdout)
  - `fin_analysis/agent.py` (stdio JSON protocol server, exposed via `fin-analysis serve`)
  - `fin_analysis/core/analyzer.py` (sentiment logic, FinBERT + lightweight)
  - `fin_analysis/core/collector.py` (news fetchers for Alpha Vantage, Finnhub)
  - `fin_analysis/core/db.py` (SQLite access)
  - `fin_analysis/service.py` (high-level orchestration)
  - `fin_analysis/paths.py` (data/config/cache locations under `~/.fin-analysis`, override via `FIN_ANALYSIS_HOME`)
  - `fin_analysis/keys.py` (API-key resolution + .env loader + sqlite/.env persistence)
- API keys resolve with precedence **env / `.env` > sqlite `settings` table > `config.json`** (`keys.resolve_all`). `fin-analysis init` stores keys in sqlite (and, with `--env`, a project-root `.env`); `collect` also prompts on first run when a TTY is present. Non-TTY invocations never block on input.
- `stock_news_analyzer.py` and `vscode_agent.py` are thin backwards-compat shims delegating to `fin_analysis.cli` / `fin_analysis.agent`.
- Packaging is via `pyproject.toml` (hatchling). Core deps are light (`requests`, `textblob`, `schedule`); FinBERT/torch live behind the optional `[finbert]` extra.

## Build, Test, and Development Commands
- `uv pip install -e .` (or `pip install -e .`) installs the package; `fin-analysis` then runs from PATH.
- `fin-analysis analyze "<text>"`, `fin-analysis report AAPL --days 7`, `fin-analysis collect --symbols AAPL TSLA`.
- `uv build` produces wheel + sdist in `dist/`; `uv publish` (or `twine upload`) releases to PyPI.
- VS Code extension: `cd vscode-extension && npm install && npm run compile` then F5 to launch an Extension Host.

## Coding Style & Naming Conventions
- Code targets Python 3.12 (`pyproject.toml`); follow PEP 8 with 4-space indents, snake_case for functions, CapWords for GUI classes, and descriptive module-level constants (e.g., `DEFAULT_INTERVAL_HOURS`).
- Keep docstrings bilingual only when user-facing strings require it; config keys must match `config.json` casing to keep JSON parsing stable.
- Keep the lightweight heuristic analyzer in `fin_analysis/core/analyzer.py` and gate FinBERT imports behind the `analysisMethod` switch to avoid unnecessary startup cost.

## Testing Guidelines
- Use `python test_finbert.py` to sanity-check fallback and FinBERT paths.
- When adding sources/schedulers, prefer small, direct tests; avoid introducing heavy frameworks unless necessary.
- For DB-affecting checks, point to a temp DB to keep `stock_news.db` clean.

## Commit & Pull Request Guidelines
- Follow the existing imperative style (`Fix FinBERT PyYAML metadata issue`); keep the subject <72 characters and describe scope/details in the body if needed.
- Each PR should link the motivating issue, note config or schema changes, and attach screenshots/GIFs when UI widgets (e.g., the news table) change.
- Document any new CLI flags, config keys, or build steps directly in README.md so downstream agents packaging the `.app` do not regress.
