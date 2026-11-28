import * as vscode from 'vscode';
import { Environment, Feature, FlagsmithClient, normaliseApiUrl } from './api';
import { publishCodeReferences } from './coderefs';
import { registerEditorFeatures } from './editor';
import { startLocalInstance } from './local';
import { FlagStore, Incident, describe, reasonText } from './store';
import { UsageIndex } from './usage';
import { AuditTree, FlagItem, FlagsTree, MissingKeyItem } from './views';

interface FlagArg {
  key?: string;
  environmentKey?: string;
}

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel('FlagLens');
  const store = new FlagStore(context, log);
  const usage = new UsageIndex();

  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  const renderStatus = () => {
    const incidents = store.connected ? store.liveIncidents() : [];
    if (incidents.length) {
      const first = incidents[0];
      status.text =
        incidents.length === 1
          ? `$(flame) ${first.feature.name} unhealthy in ${first.environment!.name}`
          : `$(flame) ${incidents.length} unhealthy flags still on`;
      status.tooltip = `FlagLens: Feature Health reports problems.\n${incidents
        .map((i) => `${i.feature.name} in ${i.environment!.name}: ${reasonText(i.event) || 'no reason given'}`)
        .join('\n')}\nClick to review.`;
      status.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
      status.command = 'flaglens.showIncidents';
    } else if (store.connected) {
      const env = store.activeEnvironment!;
      const isProd = /prod/i.test(env.name);
      status.text = `$(flag) ${store.project!.name} · ${env.name}${store.lastError ? ' $(warning)' : ''}`;
      status.tooltip = store.lastError
        ? `FlagLens: ${store.lastError}`
        : `FlagLens: ${store.client!.apiUrl}\nClick to switch environment${isProd ? '\nYou are looking at production.' : ''}`;
      status.backgroundColor = isProd ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      status.command = 'flaglens.selectEnvironment';
    } else if (store.reconnecting) {
      status.text = '$(sync~spin) Flagsmith: reconnecting';
      status.tooltip = `FlagLens is retrying the saved connection.${store.lastError ? `\nLast error: ${store.lastError}` : ''}\nClick to connect again now.`;
      status.backgroundColor = undefined;
      status.command = 'flaglens.connect';
    } else {
      status.text = '$(flag) Connect Flagsmith';
      status.tooltip = store.lastError ?? 'Connect FlagLens to a Flagsmith instance';
      status.backgroundColor = undefined;
      status.command = 'flaglens.connect';
    }
    status.show();
  };

  const flagsView = vscode.window.createTreeView('flaglens.flags', {
    treeDataProvider: new FlagsTree(store, usage),
    showCollapseAll: true,
  });
  const auditView = vscode.window.createTreeView('flaglens.audit', {
    treeDataProvider: new AuditTree(store, usage),
  });
  const updateViewMessages = () => {
    flagsView.description = store.connected ? store.activeEnvironment!.name : undefined;
    flagsView.message =
      store.connected && store.lastRefreshed
        ? `${store.features.length} flags · refreshed ${store.lastRefreshed.toLocaleTimeString()}`
        : undefined;
  };

  store.onDidChange(() => {
    renderStatus();
    updateViewMessages();
  });

  const resolveFeature = (arg: unknown): Feature | undefined => {
    if (arg instanceof FlagItem) {
      return arg.feature;
    }
    const key = (arg as FlagArg | undefined)?.key;
    return key ? store.byName.get(key) : undefined;
  };

  const resolveEnv = (arg: unknown): Environment | undefined => {
    const key = (arg as FlagArg | undefined)?.environmentKey;
    return (key && store.environments.find((e) => e.api_key === key)) || store.activeEnvironment;
  };

  const needsConfirm = (env: Environment) => {
    const mode = vscode.workspace.getConfiguration('flaglens').get<string>('confirmToggle', 'production');
    return mode === 'always' || (mode === 'production' && /prod/i.test(env.name));
  };

  const connect = async () => {
    const saved = store.saved();
    const raw = await vscode.window.showInputBox({
      title: 'Connect to Flagsmith (1/3)',
      prompt: 'Flagsmith URL. Self-hosted instances usually serve the API at the same address as the dashboard.',
      value: saved ? saved.apiUrl.replace(/\/api\/v1$/, '') : 'http://localhost:8000',
      ignoreFocusOut: true,
    });
    if (!raw) {
      return;
    }
    const apiUrl = normaliseApiUrl(raw);
    const existing = await store.readKey(apiUrl);
    const key = await vscode.window.showInputBox({
      title: 'Connect to Flagsmith (2/3)',
      prompt: 'Organisation API key (Organisation settings → API Keys). Stored in your OS keychain via VS Code secret storage.',
      password: true,
      value: existing,
      ignoreFocusOut: true,
    });
    if (!key) {
      return;
    }
    const client = new FlagsmithClient(apiUrl, key.trim());
    try {
      const projects = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Connecting to ${apiUrl}` },
        () => client.listProjects(),
      );
      if (projects.length === 0) {
        void vscode.window.showWarningMessage('Connected, but this organisation has no projects yet. Create one in the dashboard first.');
        return;
      }
      const pick =
        projects.length === 1
          ? { project: projects[0] }
          : await vscode.window.showQuickPick(
              projects.map((p) => ({ label: p.name, description: `#${p.id}`, project: p })),
              { title: 'Connect to Flagsmith (3/3): choose a project' },
            );
      if (!pick) {
        return;
      }
      await store.storeKey(apiUrl, key.trim());
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Loading flags from ${pick.project.name}` },
        () => store.connect(client, pick.project.id),
      );
      void usage.scanWorkspace();
      void vscode.window.showInformationMessage(
        `FlagLens connected to ${pick.project.name} (${store.activeEnvironment?.name}) on ${apiUrl}`,
      );
    } catch (err) {
      void vscode.window.showErrorMessage(`FlagLens: ${describe(err)}`);
    }
  };

  const toggle = async (arg: unknown) => {
    const feature = resolveFeature(arg);
    const env = resolveEnv(arg);
    if (!feature || !env) {
      return;
    }
    const current = store.stateFor(feature, env)?.enabled;
    const verb = current ? 'off' : 'on';
    if (needsConfirm(env)) {
      const answer = await vscode.window.showWarningMessage(
        `Turn "${feature.name}" ${verb} in ${env.name}?`,
        { modal: true, detail: `This changes live behaviour for every user served by ${env.name}.` },
        `Turn ${verb}`,
      );
      if (!answer) {
        return;
      }
    }
    try {
      const now = await store.toggle(feature, env);
      vscode.window.setStatusBarMessage(`$(check) ${feature.name} is now ${now ? 'on' : 'off'} in ${env.name}`, 4000);
    } catch (err) {
      void vscode.window.showErrorMessage(`FlagLens could not toggle ${feature.name}: ${describe(err)}`);
    }
  };

  /** Always confirms, whatever flaglens.confirmToggle says: this is an incident response. */
  const killSwitch = async (arg: unknown) => {
    const feature = resolveFeature(arg);
    const env = resolveEnv(arg);
    if (!feature || !env) {
      return;
    }
    if (!store.stateFor(feature, env)?.enabled) {
      void vscode.window.showInformationMessage(`"${feature.name}" is already off in ${env.name}.`);
      return;
    }
    const why = store
      .unhealthyEvents(feature)
      .filter((e) => e.environment === env.id || e.environment === null)
      .map(reasonText)
      .filter(Boolean)[0];
    const answer = await vscode.window.showWarningMessage(
      `Turn off "${feature.name}" in ${env.name}?`,
      {
        modal: true,
        detail:
          (why ? `Feature Health reports: ${why}\n\n` : '') +
          `Every ${env.name} user goes back to the code path that runs when the flag is off. No deploy needed.`,
      },
      `Turn off in ${env.name}`,
    );
    if (!answer) {
      return;
    }
    try {
      await store.toggle(feature, env);
      void vscode.window.showInformationMessage(
        `"${feature.name}" is off in ${env.name}. Feature Health will clear once the alert resolves.`,
      );
    } catch (err) {
      void vscode.window.showErrorMessage(`FlagLens could not turn off ${feature.name}: ${describe(err)}`);
    }
  };

  /** From a production alert straight to the line of code that checks the flag. */
  const revealInCode = async (key: string) => {
    const first = usage.usagesOf(key)[0];
    if (!first) {
      void vscode.window.showInformationMessage(`"${key}" is not referenced in this workspace.`);
      return;
    }
    const editor = await vscode.window.showTextDocument(first.uri, { selection: first.range, preserveFocus: false });
    editor.revealRange(first.range, vscode.TextEditorRevealType.InCenter);
  };

  const showIncidents = async () => {
    const incidents = store.liveIncidents();
    if (!incidents.length) {
      void vscode.window.showInformationMessage('No unhealthy flags are switched on right now.');
      return;
    }
    const pick = await vscode.window.showQuickPick(
      incidents.map((i) => ({
        label: `$(flame) ${i.feature.name}`,
        description: `on in ${i.environment!.name}`,
        detail: reasonText(i.event) || undefined,
        incident: i,
      })),
      { title: 'Unhealthy flags that are still on', placeHolder: 'Pick one to review in code' },
    );
    if (!pick) {
      return;
    }
    await revealInCode(pick.incident.feature.name);
    const env = pick.incident.environment!;
    const choice = await vscode.window.showWarningMessage(
      `"${pick.incident.feature.name}" is unhealthy and still on in ${env.name}.`,
      `Turn off in ${env.name}`,
    );
    if (choice) {
      await killSwitch({ key: pick.incident.feature.name, environmentKey: env.api_key });
    }
  };

  const onIncident = async ({ feature, event, environment }: Incident) => {
    const where = environment?.name ?? 'all environments';
    const why = reasonText(event);
    const live = !!environment && !!store.stateFor(feature, environment)?.enabled;
    const actions = ['Show in code', ...(live ? [`Turn off in ${where}`] : [])];
    const choice = await vscode.window.showWarningMessage(
      `Flagsmith Feature Health: "${feature.name}" is unhealthy in ${where}${event.provider_name ? ` (${event.provider_name})` : ''}.${why ? ` ${why}` : ''}`,
      ...actions,
    );
    if (choice === 'Show in code') {
      await revealInCode(feature.name);
    } else if (choice && environment) {
      await killSwitch({ key: feature.name, environmentKey: environment.api_key });
    }
  };

  const createFlag = async (keyArg?: unknown) => {
    if (!store.connected) {
      return connect();
    }
    let key = typeof keyArg === 'string' ? keyArg : keyArg instanceof MissingKeyItem ? keyArg.key : undefined;
    if (!key) {
      key = await vscode.window.showInputBox({ title: 'New Flagsmith flag', prompt: 'Flag name' });
    }
    if (!key) {
      return;
    }
    try {
      await store.createFeature(key);
      void vscode.window.showInformationMessage(
        `Created "${key}" in ${store.project!.name}. It starts off in every environment.`,
      );
    } catch (err) {
      void vscode.window.showErrorMessage(`FlagLens could not create ${key}: ${describe(err)}`);
    }
  };

  const selectEnvironment = async () => {
    if (!store.connected) {
      return connect();
    }
    const pick = await vscode.window.showQuickPick(
      store.environments.map((e) => ({
        label: e.name,
        description: e.api_key === store.activeEnvironment?.api_key ? 'current' : '',
        detail: /prod/i.test(e.name) ? 'Production: toggles ask for confirmation' : undefined,
        env: e,
      })),
      { title: `Environment in ${store.project!.name}` },
    );
    if (pick) {
      await store.setEnvironment(pick.env);
    }
  };

  context.subscriptions.push(
    log,
    store,
    usage,
    status,
    flagsView,
    auditView,
    ...registerEditorFeatures(store, usage),
    vscode.commands.registerCommand('flaglens.connect', connect),
    vscode.commands.registerCommand('flaglens.disconnect', async () => {
      await store.disconnect();
      void vscode.window.showInformationMessage('FlagLens disconnected and the API key was removed.');
    }),
    vscode.commands.registerCommand('flaglens.selectEnvironment', selectEnvironment),
    vscode.commands.registerCommand('flaglens.refresh', async () => {
      await Promise.all([store.refresh(), usage.scanWorkspace()]);
    }),
    vscode.commands.registerCommand('flaglens.toggle', toggle),
    vscode.commands.registerCommand('flaglens.createFlag', createFlag),
    vscode.commands.registerCommand('flaglens.killSwitch', killSwitch),
    vscode.commands.registerCommand('flaglens.showIncidents', showIncidents),
    store.onIncident((i) => void onIncident(i)),
    vscode.commands.registerCommand('flaglens.openInDashboard', (arg: unknown) => {
      const feature = resolveFeature(arg);
      const url = feature ? store.featureUrl(feature) : store.dashboardUrl;
      if (url) {
        void vscode.env.openExternal(vscode.Uri.parse(url));
      }
    }),
    vscode.commands.registerCommand('flaglens.copyKey', (arg: unknown) => {
      const feature = resolveFeature(arg);
      if (feature) {
        void vscode.env.clipboard.writeText(feature.name);
      }
    }),
    vscode.commands.registerCommand('flaglens.scanWorkspace', () => usage.scanWorkspace()),
    vscode.commands.registerCommand('flaglens.publishCodeReferences', () => publishCodeReferences(store, usage)),
    vscode.commands.registerCommand('flaglens.startLocal', () => startLocalInstance(context, connect)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration('flaglens.pollSeconds') && store.connected) {
        store.startPolling();
      }
      if (e.affectsConfiguration('flaglens.extraPatterns')) {
        void usage.scanWorkspace();
      }
    }),
  );

  renderStatus();
  void vscode.commands.executeCommand('setContext', 'flaglens.connected', false);
  void store.restore().then(() => usage.scanWorkspace());
}

export function deactivate(): void {
  // Disposables registered on the context clean everything up.
}
