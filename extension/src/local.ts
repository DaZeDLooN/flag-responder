import * as vscode from 'vscode';

const HEALTH_PATHS = ['/health/readiness/', '/health/liveness/', '/health'];

async function isUp(base: string): Promise<boolean> {
  for (const path of HEALTH_PATHS) {
    try {
      const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(3000) });
      if (res.ok) {
        return true;
      }
    } catch {
      // Not up yet.
    }
  }
  return false;
}

/**
 * Starts a self-hosted Flagsmith (Postgres + API/dashboard + task processor) with Docker Compose,
 * waits for it to become healthy and hands over to the connect flow.
 */
export async function startLocalInstance(context: vscode.ExtensionContext, connect: () => Promise<void>): Promise<void> {
  const base = 'http://localhost:8000';
  if (await isUp(base)) {
    const choice = await vscode.window.showInformationMessage(
      `A Flagsmith instance is already running at ${base}.`,
      'Connect',
      'Open dashboard',
    );
    if (choice === 'Connect') {
      await connect();
    } else if (choice === 'Open dashboard') {
      await vscode.env.openExternal(vscode.Uri.parse(base));
    }
    return;
  }

  const source = vscode.Uri.joinPath(context.extensionUri, 'resources', 'docker-compose.yml');
  await vscode.workspace.fs.createDirectory(context.globalStorageUri);
  const target = vscode.Uri.joinPath(context.globalStorageUri, 'docker-compose.yml');
  await vscode.workspace.fs.copy(source, target, { overwrite: true });

  const terminal = vscode.window.createTerminal({ name: 'Flagsmith (local)' });
  terminal.show(true);
  terminal.sendText(`docker compose -f "${target.fsPath}" -p flag-responder up -d`);

  const ready = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Starting self-hosted Flagsmith with Docker (first run downloads images)',
      cancellable: true,
    },
    async (progress, token) => {
      const started = Date.now();
      while (!token.isCancellationRequested && Date.now() - started < 300_000) {
        if (await isUp(base)) {
          return true;
        }
        progress.report({ message: `waiting for ${base} (${Math.round((Date.now() - started) / 1000)}s)` });
        await new Promise((r) => setTimeout(r, 3000));
      }
      return false;
    },
  );

  if (!ready) {
    void vscode.window.showWarningMessage(
      'Flagsmith did not come up yet. Check the "Flagsmith (local)" terminal and that Docker Desktop is running.',
    );
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    `Flagsmith is running at ${base}. Sign up there (the first user becomes admin), create an Organisation API key, then connect.`,
    'Open dashboard',
    'Connect',
  );
  if (choice === 'Open dashboard') {
    await vscode.env.openExternal(vscode.Uri.parse(base));
  } else if (choice === 'Connect') {
    await connect();
  }
}
