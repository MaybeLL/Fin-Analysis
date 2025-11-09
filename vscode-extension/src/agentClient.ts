import * as cp from 'child_process';
import * as path from 'path';
import * as readline from 'readline';
import * as vscode from 'vscode';

type Json = any;

export class AgentClient {
  private child?: cp.ChildProcessWithoutNullStreams;
  private reqId = 0;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: any) => void }>();
  private output: vscode.OutputChannel;

  constructor(private ctx: vscode.ExtensionContext) {
    this.output = vscode.window.createOutputChannel('Fin Sentiment');
  }

  private getPythonPath(): string {
    const cfg = vscode.workspace.getConfiguration();
    const custom = cfg.get<string>('finSentiment.pythonPath');
    if (custom && custom.trim()) return custom.trim();
    return process.platform === 'win32' ? 'python' : 'python3';
  }

  private getAgentWorkspace(): vscode.WorkspaceFolder {
    // Prefer a workspace that actually contains vscode_agent.py
    const folders = vscode.workspace.workspaceFolders || [];
    for (const f of folders) {
      const candidate = path.join(f.uri.fsPath, 'vscode_agent.py');
      try { require('fs').accessSync(candidate); return f; } catch {}
    }
    // Fallback: first workspace
    const ws = folders[0];
    if (!ws) throw new Error('No workspace is open.');
    return ws;
  }

  private getAgentPath(ws: vscode.WorkspaceFolder): string {
    const custom = vscode.workspace.getConfiguration().get<string>('finSentiment.agentPath');
    if (custom && custom.trim()) return custom.trim();
    return path.join(ws.uri.fsPath, 'vscode_agent.py');
  }

  async ensureStarted(): Promise<void> {
    if (this.child && !this.child.killed) return;
    const python = this.getPythonPath();
    const ws = this.getAgentWorkspace();
    const agentPath = this.getAgentPath(ws);
    const cwd = ws.uri.fsPath;

    const fs = require('fs');
    if (!fs.existsSync(agentPath)) {
      vscode.window.showErrorMessage(`Cannot find vscode_agent.py at ${agentPath}. Set setting finSentiment.agentPath or open the repo workspace.`);
      throw new Error(`Agent not found at ${agentPath}`);
    }
    this.output.appendLine(`Starting agent: ${python} ${agentPath}`);
    this.child = cp.spawn(python, [agentPath], { cwd });

    this.child.on('error', (e) => this.output.appendLine(`Agent error: ${e}`));
    this.child.stderr.on('data', (d) => this.output.append(d.toString()));

    const rl = readline.createInterface({ input: this.child.stdout });
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        const id = String(msg.id ?? '');
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        if (msg.error) pending.reject(msg.error);
        else pending.resolve(msg.result);
      } catch (e) {
        this.output.appendLine(`Parse error: ${e}`);
      }
    });

    // init: set config + method
    const cfg = vscode.workspace.getConfiguration();
    const configPath = cfg.get<string>('finSentiment.configPath') || 'config.json';
    const method = cfg.get<string>('finSentiment.analysisMethod') || 'auto';
    await this.request('setConfigPath', { path: configPath }).catch(() => {});
    await this.request('setAnalysisMethod', { method }).catch(() => {});
  }

  async request(method: string, params?: Json): Promise<Json> {
    await this.ensureStarted();
    const id = String(++this.reqId);
    const payload = { id, method, params: params || {} };
    const p = new Promise<Json>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.child!.stdin.write(JSON.stringify(payload) + '\n');
    return p;
  }

  dispose() {
    if (this.child && !this.child.killed) {
      try { this.child.stdin.write(JSON.stringify({ id: 'shutdown', method: 'shutdown' }) + '\n'); } catch {}
      this.child.kill();
    }
    this.output.dispose();
  }
}
