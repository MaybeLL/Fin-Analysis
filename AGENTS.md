# Repository Guidelines

## Project Structure & Module Organization
- `fin_analysis/` is the Python package used by the VS Code extension and CLI:
  - `fin_analysis/core/analyzer.py` (sentiment logic, FinBERT + lightweight)
  - `fin_analysis/core/collector.py` (news fetchers for Alpha Vantage, Finnhub)
  - `fin_analysis/core/db.py` (SQLite access)
  - `fin_analysis/service.py` (high-level orchestration)
- `stock_news_analyzer.py` remains as a thin CLI entry, delegating to `fin_analysis.service`.
- `vscode_agent.py` is the stdio JSON bridge consumed by the VS Code extension in `vscode-extension/`.
- Legacy GUI/build artifacts have been removed (e.g., `gui_app.py`, `*.spec`, PyInstaller scripts) to streamline the codebase.

## Build, Test, and Development Commands
- `pip install -r requirements.txt` installs dependencies.
- `python stock_news_analyzer.py` runs the CLI; use `--once` for single cycle or `--report AAPL --days 7` for a summary.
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
