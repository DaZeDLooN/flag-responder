import * as vscode from 'vscode';
import { closestKey } from './scanner';
import { FlagStore, reasonText } from './store';
import { UsageIndex, referencesIn } from './usage';
import { formatValue } from './views';
import { codeSpan, escapeMarkdown as esc, safeHttpUrl } from './markdown';
import { OverrideCounts, leadingVariant } from './api';
import { describeLive, isLive, planText } from './incident';
import { duration } from './timing';

/** " (+1 segment override)" for the hover table, or nothing. */
function overrideNote(c: OverrideCounts | undefined): string {
  if (!c || (!c.segments && !c.identities)) {
    return '';
  }
  const parts = [
    ...(c.segments ? [`${c.segments} segment`] : []),
    ...(c.identities ? [`${c.identities} identity`] : []),
  ];
  const total = c.segments + c.identities;
  return ` (+${parts.join(', ')} override${total === 1 ? '' : 's'})`;
}

const SELECTOR: vscode.DocumentSelector = [{ scheme: 'file' }, { scheme: 'untitled' }];

function envShort(name: string): string {
  return name.length <= 12 ? name : `${name.slice(0, 11)}…`;
}

export class FlagCodeLens implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;

  constructor(private readonly store: FlagStore) {
    store.onDidChange(() => this.emitter.fire());
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.store.connected || !vscode.workspace.getConfiguration('flaglens').get('codeLens', true)) {
      return [];
    }
    const lenses: vscode.CodeLens[] = [];
    const seenLines = new Set<string>();
    for (const ref of referencesIn(document)) {
      const id = `${ref.range.start.line}:${ref.key}`;
      if (seenLines.has(id)) {
        continue;
      }
      seenLines.add(id);
      const feature = this.store.byName.get(ref.key);
      const range = new vscode.Range(ref.range.start, ref.range.start);
      if (!feature) {
        if (ref.strong) {
          lenses.push(
            new vscode.CodeLens(range, {
              title: `$(warning) "${ref.key}" is not in Flagsmith — create it`,
              command: 'flaglens.createFlag',
              arguments: [ref.key],
            }),
          );
        }
        continue;
      }
      const env = this.store.activeEnvironment!;
      const state = this.store.stateFor(feature, env);
      const on = !!state?.enabled;
      lenses.push(
        new vscode.CodeLens(range, {
          title: `${on ? '$(pass-filled)' : '$(circle-large-outline)'} ${ref.key}: ${on ? 'on' : 'off'} ${overrideNote(this.store.overridesFor(feature, env)) ? 'by default ' : ''}in ${env.name}${overrideNote(this.store.overridesFor(feature, env))} — toggle`,
          command: 'flaglens.toggle',
          arguments: [{ key: ref.key, environmentKey: env.api_key }],
        }),
      );
      const summary = this.store.environments
        .map((e) => `${envShort(e.name)} ${this.store.stateFor(feature, e)?.enabled ? '✓' : '✗'}`)
        .join('  ');
      lenses.push(
        new vscode.CodeLens(range, {
          title:
            summary +
            (this.store.isStale(feature) ? '  · stale' : '') +
            (this.store.isUnhealthy(feature) ? '  · $(pulse) unhealthy' : ''),
          command: 'flaglens.openInDashboard',
          arguments: [{ key: ref.key }],
        }),
      );
      // One lens per environment where the alert applies and the flag is still on.
      const lensFor = new Set<number>();
      for (const e of this.store.unhealthyEvents(feature)) {
        for (const hurt of this.store.eventEnvironments(e)) {
          if (lensFor.has(hurt.id) || !this.store.isLiveIn(feature, hurt)) {
            continue;
          }
          lensFor.add(hurt.id);
          const why = reasonText(e);
          lenses.push(
            new vscode.CodeLens(range, {
              title: `$(flame) Unhealthy in ${hurt.name}${why ? `: ${why.length > 60 ? why.slice(0, 59) + '…' : why}` : ''} — turn off in ${hurt.name}`,
              command: 'flaglens.killSwitch',
              arguments: [{ key: ref.key, environmentKey: hurt.api_key }],
            }),
          );
        }
      }
      for (const env of this.store.environments) {
        const plan = this.store.restorePlan(feature, env);
        if (!plan || this.store.latestHealth(feature, env)?.type === 'UNHEALTHY') {
          continue;
        }
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(history) Kill switch turned this off in ${env.name} — turn back on for ${planText(plan)}`,
            command: 'flaglens.restoreAfterIncident',
            arguments: [{ key: ref.key, environmentKey: env.api_key }],
          }),
        );
      }
      const active = this.store.activeEnvironment;
      const experiment = active ? this.store.experimentFor(feature, active) : undefined;
      if (active && experiment) {
        const lead = leadingVariant(this.store.resultsFor(active, experiment));
        lenses.push(
          new vscode.CodeLens(range, {
            title: `$(beaker) A/B test "${experiment.name}" ${experiment.status} in ${active.name} · ${lead ? lead.text : 'no results yet'}`,
            command: 'flaglens.openInDashboard',
            arguments: [{ key: ref.key, environmentKey: active.api_key }],
          }),
        );
      }
    }
    return lenses;
  }
}

export class FlagHover implements vscode.HoverProvider {
  constructor(
    private readonly store: FlagStore,
    private readonly usage: UsageIndex,
  ) {}

  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    if (!this.store.connected) {
      return undefined;
    }
    const ref = referencesIn(document).find((r) => r.range.contains(position));
    if (!ref) {
      return undefined;
    }
    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = {
      enabledCommands: [
        'flaglens.toggle',
        'flaglens.createFlag',
        'flaglens.openInDashboard',
        'flaglens.killSwitch',
        'flaglens.copyIncidentSummary',
        'flaglens.copyAlertRule',
        'flaglens.restoreAfterIncident',
        'flaglens.checkUser',
      ],
    };
    md.supportHtml = false;
    const feature = this.store.byName.get(ref.key);
    const instance = this.store.dashboardUrl ?? '';
    if (!feature) {
      const suggestion = closestKey(ref.key, this.store.byName.keys());
      md.appendMarkdown(`$(warning) **${esc(ref.key)}** does not exist in **${esc(this.store.project!.name)}** on ${codeSpan(instance)}.\n\n`);
      md.appendMarkdown('Your SDK will fall back to its default for this key.\n\n');
      if (suggestion) {
        md.appendMarkdown(`Did you mean **${esc(suggestion)}**?\n\n`);
      }
      const args = encodeURIComponent(JSON.stringify([ref.key]));
      md.appendMarkdown(`[$(add) Create "${esc(ref.key)}" in Flagsmith](command:flaglens.createFlag?${args})`);
      return new vscode.Hover(md, ref.range);
    }

    md.appendMarkdown(`$(flag) **${esc(feature.name)}**`);
    if (this.store.isStale(feature)) {
      md.appendMarkdown(' · $(history) stale');
    }
    md.appendMarkdown(`\n\n`);
    for (const e of this.store.unhealthyEvents(feature)) {
      const reason = reasonText(e);
      md.appendMarkdown(
        `$(flame) **Unhealthy in ${esc(this.store.environmentName(e.environment))}**${e.provider_name ? ` (reported by ${esc(e.provider_name)})` : ''}${reason ? `: ${esc(reason)}` : ''}`,
      );
      for (const u of e.reason?.url_blocks ?? []) {
        const link = safeHttpUrl(u.url);
        if (link) {
          md.appendMarkdown(` · [${esc(u.title ?? 'Alert')}](${link})`);
        }
      }
      const hurt = this.store.environmentById(e.environment);
      const timing = this.store.changeTiming(feature, e);
      if (timing) {
        md.appendMarkdown(` · $(history) flag changed ${esc(timing)}`);
      }
      if (hurt) {
        const detail = this.store.liveDetail(feature, hurt);
        if (detail && isLive(detail) && (detail.segments.length || detail.identities)) {
          md.appendMarkdown(` · still on for ${esc(describeLive(detail))}`);
        }
        const args = encodeURIComponent(JSON.stringify([{ key: feature.name, environmentKey: hurt.api_key }]));
        if (this.store.isLiveIn(feature, hurt)) {
          md.appendMarkdown(` · [$(debug-stop) Turn off in ${esc(hurt.name)}](command:flaglens.killSwitch?${args})`);
        }
        md.appendMarkdown(` · [$(copy) Copy incident summary](command:flaglens.copyIncidentSummary?${args})`);
      }
      md.appendMarkdown('\n\n');
    }
    for (const env of this.store.environments) {
      const plan = this.store.restorePlan(feature, env);
      if (!plan) {
        continue;
      }
      const args = encodeURIComponent(JSON.stringify([{ key: feature.name, environmentKey: env.api_key }]));
      md.appendMarkdown(
        `$(history) **Kill switch** turned it off in ${esc(env.name)} ${esc(duration(Date.now() - Date.parse(plan.at)))} ago for ${esc(planText(plan))} · [$(debug-restart) Turn those back on](command:flaglens.restoreAfterIncident?${args})\n\n`,
      );
    }
    for (const env of this.store.environments) {
      const x = this.store.experimentFor(feature, env);
      if (!x) {
        continue;
      }
      const rollout = x.experiment_rollout;
      const variantShare = (rollout?.multivariate_feature_state_values ?? []).reduce((n, v) => n + v.percentage_allocation, 0);
      const split = rollout ? ` · ${rollout.rollout_percentage}% of users, ${100 - variantShare}% control / ${variantShare}% variant` : '';
      md.appendMarkdown(`$(beaker) **A/B test "${esc(x.name)}"** in ${esc(env.name)}: ${esc(x.status)}${split}\n\n`);
      const metric = this.store.resultsFor(env, x)?.metrics[0];
      const metricName = x.metrics?.find((m) => m.metric === metric?.metric_id)?.metric_name ?? 'primary metric';
      if (metric) {
        for (const [variant, totals] of Object.entries(metric.variants)) {
          const inf = metric.inference[variant];
          const rate = totals.n ? `${Math.round((totals.sum / totals.n) * 1000) / 10}%` : '—';
          md.appendMarkdown(
            `- ${codeSpan(variant)}: ${totals.n} users, ${esc(metricName)} ${rate}` +
              (inf
                ? `, lift ${inf.lift >= 0 ? '+' : ''}${Math.round(inf.lift * 100)}% (95% interval ${Math.round(inf.ci_low * 100)}% to ${Math.round(inf.ci_high * 100)}%), ${Math.round(inf.chance_to_win * 100)}% chance to win`
                : '') +
              '\n',
          );
        }
        md.appendMarkdown('\n');
      } else {
        md.appendMarkdown('No results yet.\n\n');
      }
    }
    if (feature.description) {
      md.appendMarkdown(`${esc(feature.description)}\n\n`);
    }
    md.appendMarkdown('| Environment | State | Value | Action |\n|---|---|---|---|\n');
    for (const env of this.store.environments) {
      const s = this.store.stateFor(feature, env);
      const args = encodeURIComponent(JSON.stringify([{ key: feature.name, environmentKey: env.api_key }]));
      const active = env.api_key === this.store.activeEnvironment?.api_key ? ' ←' : '';
      md.appendMarkdown(
        `| ${esc(env.name)}${active} | ${s?.enabled ? '$(pass-filled) on' : '$(circle-large-outline) off'}${overrideNote(this.store.overridesFor(feature, env))} | ${formatValue(s?.feature_state_value) ? codeSpan(formatValue(s?.feature_state_value), true) : '—'} | [toggle](command:flaglens.toggle?${args}) |\n`,
      );
    }
    const tags = this.store.tagsFor(feature).map((t) => codeSpan(t.label));
    const refs = this.usage.usagesOf(feature.name).length;
    md.appendMarkdown(`\n${tags.length ? `Tags: ${tags.join(' ')} · ` : ''}${refs} reference${refs === 1 ? '' : 's'} in this workspace\n\n`);
    const url = this.store.featureUrl(feature);
    const link = url ? safeHttpUrl(url) : undefined;
    if (link) {
      const ruleArgs = encodeURIComponent(JSON.stringify([{ key: feature.name }]));
      md.appendMarkdown(
        `[$(link-external) Open in Flagsmith](${link}) · [$(person) Check a user](command:flaglens.checkUser?${ruleArgs}) · [$(bell) Alert rule](command:flaglens.copyAlertRule?${ruleArgs}) · served by ${codeSpan(instance)}`,
      );
    }
    return new vscode.Hover(md, ref.range);
  }
}

export const DIAG_UNKNOWN = 'flaglens.unknown-flag';
export const DIAG_STALE = 'flaglens.stale-flag';

export class FlagDiagnostics implements vscode.Disposable {
  private readonly collection = vscode.languages.createDiagnosticCollection('flaglens');
  private readonly subs: vscode.Disposable[] = [];
  private timers = new Map<string, NodeJS.Timeout>();

  constructor(private readonly store: FlagStore) {
    this.subs.push(
      this.collection,
      store.onDidChange(() => this.refreshAll()),
      vscode.workspace.onDidOpenTextDocument((d) => this.update(d)),
      vscode.workspace.onDidChangeTextDocument((e) => this.schedule(e.document)),
      vscode.workspace.onDidCloseTextDocument((d) => this.collection.delete(d.uri)),
    );
    this.refreshAll();
  }

  private schedule(doc: vscode.TextDocument): void {
    const k = doc.uri.toString();
    clearTimeout(this.timers.get(k));
    this.timers.set(k, setTimeout(() => this.update(doc), 300));
  }

  refreshAll(): void {
    vscode.workspace.textDocuments.forEach((d) => this.update(d));
  }

  update(doc: vscode.TextDocument): void {
    if (!this.store.connected || (doc.uri.scheme !== 'file' && doc.uri.scheme !== 'untitled')) {
      this.collection.delete(doc.uri);
      return;
    }
    const project = this.store.project!.name;
    const diags: vscode.Diagnostic[] = [];
    for (const ref of referencesIn(doc)) {
      const feature = this.store.byName.get(ref.key);
      if (!feature && ref.strong) {
        const suggestion = closestKey(ref.key, this.store.byName.keys());
        const d = new vscode.Diagnostic(
          ref.range,
          `Flag "${ref.key}" does not exist in Flagsmith project "${project}". The SDK will silently fall back to its default.` +
            (suggestion ? ` Did you mean "${suggestion}"?` : ''),
          vscode.DiagnosticSeverity.Warning,
        );
        d.source = 'Flag Responder';
        d.code = DIAG_UNKNOWN;
        diags.push(d);
      } else if (feature && this.store.isUnhealthy(feature)) {
        const events = this.store.unhealthyEvents(feature);
        const envs = [...new Set(events.map((e) => this.store.environmentName(e.environment)))];
        const live = events.some((e) => this.store.eventEnvironments(e).some((env) => this.store.isLiveIn(feature, env)));
        const why = events.map(reasonText).filter(Boolean)[0];
        const d = new vscode.Diagnostic(
          ref.range,
          `Flagsmith Feature Health reports "${ref.key}" as unhealthy${envs.length ? ` in ${envs.join(', ')}` : ''}${why ? `: ${why}` : '.'}` +
            (live ? ' The flag is still on there.' : ''),
          live ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning,
        );
        d.source = 'Flag Responder';
        d.code = 'flaglens.unhealthy-flag';
        diags.push(d);
      } else if (feature && this.store.isStale(feature)) {
        const d = new vscode.Diagnostic(
          ref.range,
          `Flag "${ref.key}" is tagged stale in Flagsmith. Consider removing this check and the flag.`,
          vscode.DiagnosticSeverity.Information,
        );
        d.source = 'Flag Responder';
        d.code = DIAG_STALE;
        d.tags = [vscode.DiagnosticTag.Unnecessary];
        diags.push(d);
      }
    }
    this.collection.set(doc.uri, diags);
  }

  dispose(): void {
    this.timers.forEach((t) => clearTimeout(t));
    this.subs.forEach((s) => s.dispose());
  }
}

export class FlagQuickFixes implements vscode.CodeActionProvider {
  static readonly kinds = [vscode.CodeActionKind.QuickFix];

  constructor(private readonly store: FlagStore) {}

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diag of context.diagnostics) {
      if (diag.source !== 'Flag Responder' || diag.code !== DIAG_UNKNOWN) {
        continue;
      }
      const key = document.getText(diag.range);
      const suggestion = closestKey(key, this.store.byName.keys());
      if (suggestion) {
        const fix = new vscode.CodeAction(`Change to "${suggestion}"`, vscode.CodeActionKind.QuickFix);
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.replace(document.uri, diag.range, suggestion);
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      }
      const create = new vscode.CodeAction(`Create "${key}" in Flagsmith`, vscode.CodeActionKind.QuickFix);
      create.command = { command: 'flaglens.createFlag', title: 'Create flag', arguments: [key] };
      create.diagnostics = [diag];
      actions.push(create);
    }
    return actions;
  }
}

export function registerEditorFeatures(store: FlagStore, usage: UsageIndex): vscode.Disposable[] {
  return [
    vscode.languages.registerCodeLensProvider(SELECTOR, new FlagCodeLens(store)),
    vscode.languages.registerHoverProvider(SELECTOR, new FlagHover(store, usage)),
    vscode.languages.registerCodeActionsProvider(SELECTOR, new FlagQuickFixes(store), {
      providedCodeActionKinds: FlagQuickFixes.kinds,
    }),
    new FlagDiagnostics(store),
  ];
}
