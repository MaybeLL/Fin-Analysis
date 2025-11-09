import * as vscode from 'vscode';
import { AgentClient } from './agentClient';

export class WatchlistProvider implements vscode.TreeDataProvider<SymbolItem> {
  private _onDidChangeTreeData = new vscode.EventEmitter<SymbolItem | undefined | null | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private latestCounts = new Map<string, number>();

  constructor(private agent: AgentClient) {}

  refreshWithCounts(counts: Record<string, number>) {
    this.latestCounts = new Map(Object.entries(counts));
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: SymbolItem): vscode.TreeItem {
    return element;
  }

  getChildren(): Thenable<SymbolItem[]> {
    const cfg = vscode.workspace.getConfiguration();
    const watchlist = cfg.get<string[]>('finSentiment.watchlist') || [];
    const items = watchlist.map((sym) => {
      const count = this.latestCounts.get(sym) ?? 0;
      const item = new SymbolItem(`${sym}`, vscode.TreeItemCollapsibleState.None);
      item.description = count > 0 ? `${count} items` : undefined;
      item.command = {
        command: 'finSentiment.generateReport',
        title: 'Generate Report',
        arguments: [sym]
      };
      return item;
    });
    return Promise.resolve(items);
  }
}

class SymbolItem extends vscode.TreeItem {
  constructor(
    public readonly label: string,
    public readonly collapsibleState: vscode.TreeItemCollapsibleState
  ) {
    super(label, collapsibleState);
    this.contextValue = 'symbol';
  }
}

