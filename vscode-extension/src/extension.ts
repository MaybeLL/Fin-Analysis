import * as vscode from 'vscode';
import { AgentClient } from './agentClient';
import { WatchlistProvider } from './tree';

let client: AgentClient | undefined;

export async function activate(context: vscode.ExtensionContext) {
  client = new AgentClient(context);
  await client.ensureStarted().catch((e) => vscode.window.showErrorMessage(String(e)));

  const tree = new WatchlistProvider(client);
  vscode.window.registerTreeDataProvider('newsSentiment.watchlist', tree);

  context.subscriptions.push(
    vscode.commands.registerCommand('finSentiment.refreshNow', async () => {
      const cfg = vscode.workspace.getConfiguration();
      const watchlist = cfg.get<string[]>('finSentiment.watchlist') || [];
      try {
        const res = await client!.request('collectSymbols', { symbols: watchlist });
        tree.refreshWithCounts(res.collected || {});
        vscode.window.setStatusBarMessage('Fin Sentiment: Refreshed', 2000);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Refresh failed: ${e?.message || e}`);
      }
    }),

    vscode.commands.registerCommand('finSentiment.generateReport', async (symbol?: string) => {
      if (!symbol) {
        symbol = await vscode.window.showInputBox({ prompt: 'Enter symbol to analyze' }) || '';
      }
      if (!symbol) return;
      try {
        const res = await client!.request('runReport', { symbol, days: 7 });
        showReportWebview(context, symbol, res.report || res);
      } catch (e: any) {
        vscode.window.showErrorMessage(`Report failed: ${e?.message || e}`);
      }
    }),

    vscode.commands.registerCommand('finSentiment.configureWatchlist', async () => {
      const cfg = vscode.workspace.getConfiguration();
      const current = (cfg.get<string[]>('finSentiment.watchlist') || []).join(',');
      const input = await vscode.window.showInputBox({ prompt: 'Comma-separated symbols', value: current });
      if (input === undefined) return;
      const arr = input.split(',').map(s => s.trim()).filter(Boolean);
      await cfg.update('finSentiment.watchlist', arr, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage('Watchlist updated');
    })
  );
}

export function deactivate() {
  client?.dispose();
}

function showReportWebview(ctx: vscode.ExtensionContext, symbol: string, report: any) {
  const panel = vscode.window.createWebviewPanel(
    'finSentiment.report',
    `Sentiment Report: ${symbol}`,
    vscode.ViewColumn.Active,
    { enableScripts: true }
  );
  const html = renderReportHtml(symbol, report);
  panel.webview.html = html;
}

function renderReportHtml(symbol: string, report: any): string {
  const dist = report?.sentiment_distribution || {};
  const avg = report?.average_sentiment_score ?? 'n/a';
  const overall = report?.overall_sentiment ?? 'n/a';
  const headlines: string[] = report?.recent_headlines || [];
  const rows = headlines.map(h => `<li>${escapeHtml(h)}</li>`).join('');
  return `<!DOCTYPE html>
  <html><head><meta charset="UTF-8" />
  <style>
    body { font-family: ui-sans-serif, system-ui; padding: 16px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
    .card { border: 1px solid #ddd; border-radius: 6px; padding: 12px; }
    h2 { margin-top: 0; }
  </style>
  </head><body>
  <h2>${escapeHtml(symbol)} – Sentiment Report</h2>
  <div class="grid">
    <div class="card"><strong>Overall:</strong> ${escapeHtml(String(overall))}</div>
    <div class="card"><strong>Average Score:</strong> ${escapeHtml(String(avg))}</div>
    <div class="card"><strong>Distribution:</strong> P:${dist.positive ?? 0} N:${dist.negative ?? 0} U:${dist.neutral ?? 0}</div>
    <div class="card"><strong>Total News:</strong> ${report?.total_news ?? 0}</div>
  </div>
  <h3>Recent Headlines</h3>
  <ul>${rows}</ul>
  </body></html>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
}

