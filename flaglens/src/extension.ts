import * as vscode from 'vscode';
import { Environment, Feature, FlagsmithClient, normaliseApiUrl } from './api';
import { publishCodeReferences } from './coderefs';
import { registerEditorFeatures } from './editor';
import { startLocalInstance } from './local';
import { FlagStore, describe } from './store';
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
    if (store.connected) {
      const env = store.activeEnvironment!;
      const isProd = /prod/i.test(env.name);
      status.text = `$(flag) ${store.project!.name} · ${env.name}${store.lastError ? ' $(warning)' : ''}`;
      status.tooltip = store.lastError
        ? `FlagLens: ${store.lastError}`
        : `FlagLens: ${store.client!.apiUrl}\nClick to switch environment${isProd ? '\nYou are looking at production.' : ''}`;
      status.backgroundColor = isProd ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
      status.command = 'flaglens.selectEnvironment';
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
