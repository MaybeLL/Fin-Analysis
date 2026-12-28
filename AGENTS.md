# Repository Guidelines

## Structure
- `src/main.ts` is the executable; `src/cli.ts` defines every command in the `COMMANDS` table (options, help, handler). Keep it thin; put no business rules here.
- Queries, one module per kind of data: `src/quotes.ts`, `fundamentals.ts`, `earnings.ts`, `history.ts`, `news.ts`
- Shared: `context.ts` (config, database, API keys), `caching.ts` (cache-then-fetch, stale fallback), `profiles.ts` (company name, currency), `keys.ts`, `errors.ts`, `paths.ts`, `skill.ts` (installs `skills/fin-analysis/SKILL.md`)
- `src/core/`: provider clients (`finnhub.ts`, `alpha-vantage.ts`, `http.ts`), `db.ts` (SQLite, times in UTC), `relevance.ts` (does an article mention the company; applied when reading), `lexicon.ts` (sentiment)

To add a kind of data: add a fetcher in a provider client, a query module that uses `fetchCached`, a `COMMANDS` entry, and a row in `skills/fin-analysis/SKILL.md`.

## Commands
- `npm install`, `npm test` (type-checks, builds, runs all tests), `npm run build`

## Rules
- No runtime dependencies: use what Node 22.13 provides.
- stdout carries exactly one JSON object; everything else goes to stderr.
- Anticipated failures are `FinAnalysisError` with a stable `code`. Messages must never contain API keys.
- A failed fetch must never look like "no data".
- Provider figures can be ambiguous (currency, share class, bank revenue). Withhold them as null and explain in `warnings`.
- The database holds the user's keys and news. Change its schema only with a migration.

## Tests
- `test/support.ts` provides an isolated data directory and a fake network; tests never touch the real ones.
- Add a focused regression test for every behavior change.

## Commits and pull requests
- Imperative subject under 72 characters; details in the body.
- Note changes to commands, output fields, config, or the database schema.
- Never commit API keys, `.env`, or databases.
