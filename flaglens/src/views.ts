import * as vscode from 'vscode';
import { codeSpan, escapeMarkdown as esc } from './markdown';
import { Feature } from './api';
import { FlagStore } from './store';
import { Usage, UsageIndex } from './usage';

export function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  const s = typeof value === 'string' ? value : JSON.stringify(value);
  return s.length > 40 ? `${s.slice(0, 37)}...` : s;
}

function relative(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false);
}

export class UsageItem extends vscode.TreeItem {
  constructor(usage: Usage) {
    super(`${relative(usage.uri)}:${usage.range.start.line + 1}`, vscode.TreeItemCollapsibleState.None);
    this.iconPath = new vscode.ThemeIcon('go-to-file');
    this.command = {
      command: 'vscode.open',
      title: 'Open reference',
      arguments: [usage.uri, { selection: usage.range }],
    };
  }
}

export class FlagItem extends vscode.TreeItem {
  constructor(
    readonly feature: Feature,
    store: FlagStore,
    readonly usages: Usage[],
  ) {
    super(
      feature.name,
      usages.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
    );
    const state = store.stateFor(feature);
    const on = !!state?.enabled;
    const stale = store.isStale(feature);
    const unhealthy = store.isUnhealthy(feature);
    const value = formatValue(state?.feature_state_value);
    const parts = [on ? 'on' : 'off'];
    const overrides = store.activeEnvironment ? store.overridesFor(feature, store.activeEnvironment) : undefined;
    const overrideTotal = (overrides?.segments ?? 0) + (overrides?.identities ?? 0);
    if (overrideTotal) {
      parts.push(`+${overrideTotal} override${overrideTotal === 1 ? '' : 's'}`);
    }
    if (value) {
      parts.push(`"${value}"`);
    }
    parts.push(usages.length === 1 ? '1 ref' : `${usages.length} refs`);
    if (stale) {
      parts.push('stale');
    }
    if (unhealthy) {
      parts.push('unhealthy');
    }
    this.description = parts.join(' · ');
    this.iconPath = unhealthy
      ? new vscode.ThemeIcon('pulse', new vscode.ThemeColor('errorForeground'))
      : on
      ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
      : new vscode.ThemeIcon('circle-large-outline', new vscode.ThemeColor('disabledForeground'));
    this.contextValue = 'flag';
    const tip = new vscode.MarkdownString(undefined, true);
    tip.appendMarkdown(`**${esc(feature.name)}**\n\n`);
    if (feature.description) {
      tip.appendMarkdown(`${esc(feature.description)}\n\n`);
    }
    for (const env of store.environments) {
      const s = store.stateFor(feature, env);
      tip.appendMarkdown(`- ${esc(env.name)}: ${s?.enabled ? 'on' : 'off'}${s && formatValue(s.feature_state_value) ? ` (${codeSpan(formatValue(s.feature_state_value))})` : ''}\n`);
    }
    this.tooltip = tip;
  }
}

export class FlagsTree implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(
    private readonly store: FlagStore,
    private readonly usage: UsageIndex,
  ) {
    store.onDidChange(() => this.emitter.fire());
    usage.onDidChange(() => this.emitter.fire());
  }

  getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
    return item;
  }

  getChildren(item?: vscode.TreeItem): vscode.TreeItem[] {
    if (item instanceof FlagItem) {
      return item.usages.map((u) => new UsageItem(u));
    }
    if (item) {
      return [];
    }
    if (!this.store.connected) {
      return [];
    }
    if (this.store.lastError) {
      const err = new vscode.TreeItem(this.store.lastError);
      err.iconPath = new vscode.ThemeIcon('error', new vscode.ThemeColor('errorForeground'));
      return [err];
    }
    return this.store.features.map((f) => new FlagItem(f, this.store, this.usage.usagesOf(f.name)));
  }
}

class GroupItem extends vscode.TreeItem {
  constructor(
    label: string,
    readonly children: vscode.TreeItem[],
    icon: string,
    color: string | undefined,
    readonly help: string,
  ) {
    super(`${label} (${children.length})`, vscode.TreeItemCollapsibleState.Expanded);
    this.iconPath = new vscode.ThemeIcon(icon, color ? new vscode.ThemeColor(color) : undefined);
    this.tooltip = help;
  }
}

export class MissingKeyItem extends vscode.TreeItem {
  constructor(
    readonly key: string,
    readonly usages: Usage[],
  ) {
    super(key, vscode.TreeItemCollapsibleState.Collapsed);
    this.description = usages.length === 1 ? '1 ref' : `${usages.length} refs`;
    this.contextValue = 'missingKey';
    this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
  }
}

/** Code vs Flagsmith: what is missing, unused or stale. */
export class AuditTree implements vscode.TreeDataProvider<vscode.TreeItem> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;

  constructor(
    private readonly store: FlagStore,
    private readonly usage: UsageIndex,
  ) {
    store.onDidChange(() => this.emitter.fire());
    usage.onDidChange(() => this.emitter.fire());
  }

  getTreeItem(item: vscode.TreeItem): vscode.TreeItem {
    return item;
  }

  getChildren(item?: vscode.TreeItem): vscode.TreeItem[] {
    if (item instanceof GroupItem) {
      return item.children;
    }
    if (item instanceof MissingKeyItem) {
      return item.usages.map((u) => new UsageItem(u));
    }
    if (item instanceof FlagItem) {
      return item.usages.map((u) => new UsageItem(u));
    }
    if (item || !this.store.connected) {
      return [];
    }
    if (this.usage.scanning) {
      return [new vscode.TreeItem('Scanning workspace...')];
    }
    const keys = this.usage.allKeys();
    const missing = [...keys.entries()]
      .filter(([k, u]) => !this.store.byName.has(k) && u.some((x) => x.strong))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, u]) => new MissingKeyItem(k, u));
    const unused = this.store.features
      .filter((f) => !keys.has(f.name))
      .map((f) => new FlagItem(f, this.store, []));
    const unhealthy = this.store.features
      .filter((f) => this.store.isUnhealthy(f))
      .map((f) => new FlagItem(f, this.store, keys.get(f.name) ?? []));
    const staleInCode = this.store.features
      .filter((f) => this.store.isStale(f) && keys.has(f.name))
      .map((f) => new FlagItem(f, this.store, keys.get(f.name) ?? []));
    const groups = [
      new GroupItem(
        'Unhealthy',
        unhealthy,
        'pulse',
        'errorForeground',
        'Flagsmith Feature Health reports these as unhealthy. Check the alert before you roll further.',
      ),
      new GroupItem(
        'Missing in Flagsmith',
        missing,
        'warning',
        'problemsWarningIcon.foreground',
        'Keys used in code that do not exist in this Flagsmith project. These always fall back to defaults: usually a typo or a flag nobody created.',
      ),
      new GroupItem(
        'Stale but still in code',
        staleInCode,
        'history',
        'problemsInfoIcon.foreground',
        'Flagsmith tagged these as stale, but the code still checks them. Remove the checks, then delete the flag.',
      ),
      new GroupItem(
        'Not referenced in code',
        unused,
        'circle-slash',
        undefined,
        'Flags in Flagsmith that this workspace never reads. Candidates for cleanup, or used by another repo.',
      ),
    ];
    return unhealthy.length ? groups : groups.slice(1);
  }
}
