import * as vscode from 'vscode';
import { FlagReference, compileExtraPatterns, scanText } from './scanner';

export interface Usage {
  uri: vscode.Uri;
  range: vscode.Range;
  strong: boolean;
}

const INCLUDE = '**/*.{ts,tsx,js,jsx,mjs,cjs,vue,svelte,py,go,java,kt,kts,cs,rb,php,swift,dart,rs}';
const EXCLUDE = '**/{node_modules,dist,out,build,.git,.next,venv,.venv,__pycache__,vendor,target}/**';

export function extraPatterns(): RegExp[] {
  return compileExtraPatterns(vscode.workspace.getConfiguration('flaglens').get<string[]>('extraPatterns', []));
}

export function referencesIn(document: vscode.TextDocument): (FlagReference & { range: vscode.Range })[] {
  return scanText(document.getText(), extraPatterns()).map((r) => ({
    ...r,
    range: new vscode.Range(document.positionAt(r.start), document.positionAt(r.end)),
  }));
}

/** Where every flag key is used across the workspace. A local, any-VCS take on Code References. */
export class UsageIndex implements vscode.Disposable {
  private byFile = new Map<string, { key: string; usage: Usage }[]>();
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly subs: vscode.Disposable[] = [];
  scanning = false;

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher(INCLUDE);
    this.subs.push(
      watcher,
      watcher.onDidChange((u) => void this.scanFile(u).then(() => this.emitter.fire())),
      watcher.onDidCreate((u) => void this.scanFile(u).then(() => this.emitter.fire())),
      watcher.onDidDelete((u) => {
        this.byFile.delete(u.toString());
        this.emitter.fire();
      }),
      vscode.workspace.onDidChangeTextDocument((e) => this.updateFromDocument(e.document)),
    );
  }

  async scanWorkspace(): Promise<void> {
    this.scanning = true;
    this.emitter.fire();
    try {
      const files = await vscode.workspace.findFiles(INCLUDE, EXCLUDE, 5000);
      this.byFile.clear();
      await Promise.all(files.map((f) => this.scanFile(f)));
    } finally {
      this.scanning = false;
      this.emitter.fire();
    }
  }

  private async scanFile(uri: vscode.Uri): Promise<void> {
    if (/[\\/](node_modules|dist|out|\.git)[\\/]/.test(uri.fsPath)) {
      return;
    }
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      if (bytes.byteLength > 1_000_000) {
        return;
      }
      const text = Buffer.from(bytes).toString('utf8');
      this.setFile(uri, text);
    } catch {
      this.byFile.delete(uri.toString());
    }
  }

  private updateFromDocument(doc: vscode.TextDocument): void {
    if (doc.uri.scheme !== 'file' || !vscode.languages.match({ pattern: INCLUDE }, doc)) {
      return;
    }
    this.setFile(doc.uri, doc.getText());
    this.emitter.fire();
  }

  private setFile(uri: vscode.Uri, text: string): void {
    const refs = scanText(text, extraPatterns());
    if (refs.length === 0) {
      this.byFile.delete(uri.toString());
      return;
    }
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        lineStarts.push(i + 1);
      }
    }
    const pos = (offset: number) => {
      let lo = 0;
      let hi = lineStarts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (lineStarts[mid] <= offset) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      return new vscode.Position(lo, offset - lineStarts[lo]);
    };
    this.byFile.set(
      uri.toString(),
      refs.map((r) => ({
        key: r.key,
        usage: { uri, range: new vscode.Range(pos(r.start), pos(r.end)), strong: r.strong },
      })),
    );
  }

  usagesOf(key: string): Usage[] {
    const out: Usage[] = [];
    for (const entries of this.byFile.values()) {
      for (const e of entries) {
        if (e.key === key) {
          out.push(e.usage);
        }
      }
    }
    return out;
  }

  /** Every key referenced in code, with its usages. */
  allKeys(): Map<string, Usage[]> {
    const map = new Map<string, Usage[]>();
    for (const entries of this.byFile.values()) {
      for (const e of entries) {
        const list = map.get(e.key) ?? [];
        list.push(e.usage);
        map.set(e.key, list);
      }
    }
    return map;
  }

  dispose(): void {
    this.subs.forEach((s) => s.dispose());
    this.emitter.dispose();
  }
}
