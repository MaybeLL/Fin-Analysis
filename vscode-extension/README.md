# Financial News Sentiment (VS Code Extension)

A minimal VS Code extension that spawns the Python analyzer via stdio to fetch news for your watchlist and generate sentiment reports.

## Requirements
- Python 3.9+ available on PATH (or set `finSentiment.pythonPath`).
- This repository checked out as your workspace (the extension calls `vscode_agent.py`).
- API keys configured in `config.json` at the workspace root.

## Settings
- `finSentiment.watchlist`: Array of symbols (e.g., ["AAPL","TSLA"]).
- `finSentiment.configPath`: Path to `config.json` (default `config.json`).
- `finSentiment.analysisMethod`: `auto` | `finbert` | `lightweight`.
- `finSentiment.pythonPath`: Optional Python path.

## Commands
- Fin Sentiment: Configure Watchlist — edit your watchlist.
- Fin Sentiment: Refresh Now — fetch and analyze latest news for the watchlist.
- Fin Sentiment: Generate Report — show a per-symbol report in a webview.

## Develop
- `cd vscode-extension`
- `npm install` (requires network; optional if building locally)
- `npm run compile`
- Press F5 in VS Code to run the Extension Host.

Notes
- The extension searches all workspace folders for `vscode_agent.py`. If your active workspace isn’t the repo root, set `finSentiment.agentPath` to the absolute path of `vscode_agent.py`.
- The agent uses stdio JSON; stdout is JSON-only and logs go to the output channel.
- FinBERT is optional and downloads on demand (toggle via setting). If network-restricted, the lightweight analyzer is used.
