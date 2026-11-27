import * as vscode from 'vscode';
import { toHttpsRepoUrl } from './gitUrl';
import { FlagStore, describe } from './store';
import { UsageIndex } from './usage';

// Minimal slice of the built-in Git extension API (vscode.git, API version 1).
interface GitRepository {
  rootUri: vscode.Uri;
  state: {
    HEAD?: { commit?: string; name?: string };
    remotes: { name: string; fetchUrl?: string; pushUrl?: string }[];
  };
}
interface GitApi {
  repositories: GitRepository[];
}

async function gitApi(): Promise<GitApi | undefined> {
  const ext = vscode.extensions.getExtension<{ getAPI(v: 1): GitApi }>('vscode.git');
  if (!ext) {
    return undefined;
  }
  const exports = ext.isActive ? ext.exports : await ext.activate();
  return exports.getAPI(1);
}

/**
 * Publishes the workspace scan to Flagsmith's Code References, so the dashboard shows where each flag
 * is used. Flagsmith's own scanner runs in GitHub Actions; this works from any local git checkout.
 */
export async function publishCodeReferences(store: FlagStore, usage: UsageIndex): Promise<void> {
  if (!store.connected || !store.client || !store.project) {
    void vscode.window.showWarningMessage('Connect FlagLens to Flagsmith first.');
    return;
  }
  const api = await gitApi();
  const repo = api?.repositories[0];
  const remote = repo?.state.remotes.find((r) => r.name === 'origin') ?? repo?.state.remotes[0];
  let repositoryUrl = remote ? toHttpsRepoUrl(remote.fetchUrl ?? remote.pushUrl ?? '') : undefined;
  const revision = repo?.state.HEAD?.commit;

  if (!repo || !revision) {
    void vscode.window.showWarningMessage('Code References need a git repository with at least one commit.');
    return;
  }
  if (!repositoryUrl) {
    repositoryUrl = await vscode.window.showInputBox({
      title: 'Repository URL for Code References',
      prompt: 'This repository has no remote. Enter the URL Flagsmith should link references to.',
      placeHolder: 'https://github.com/owner/repo',
    });
    if (!repositoryUrl) {
      return;
    }
  }

  await usage.scanWorkspace();
  const root = repo.rootUri.fsPath;
  const references: { feature_name: string; file_path: string; line_number: number }[] = [];
  for (const [key, uses] of usage.allKeys()) {
    if (!store.byName.has(key)) {
      continue;
    }
    for (const u of uses) {
      if (!u.uri.fsPath.startsWith(root)) {
        continue;
      }
      const relativePath = u.uri.fsPath.slice(root.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
      references.push({ feature_name: key, file_path: relativePath, line_number: u.range.start.line + 1 });
    }
  }

  const project = store.project;
  const short = revision.slice(0, 7);
  const answer = await vscode.window.showInformationMessage(
    `Publish ${references.length} code references for ${new Set(references.map((r) => r.feature_name)).size} flags to "${project.name}"?`,
    { modal: true, detail: `Repository: ${repositoryUrl}\nCommit: ${short}\nOnly file paths and line numbers are sent, never source code.` },
    'Publish',
  );
  if (answer !== 'Publish') {
    return;
  }
  try {
    await store.client.uploadCodeReferences(project.id, {
      repository_url: repositoryUrl,
      revision,
      code_references: references,
    });
    const open = await vscode.window.showInformationMessage(
      `Published ${references.length} code references at ${short}. Open a flag in Flagsmith to see them.`,
      'Open Flagsmith',
    );
    if (open && store.dashboardUrl) {
      void vscode.env.openExternal(vscode.Uri.parse(`${store.dashboardUrl}/project/${project.id}/environment/${store.activeEnvironment!.api_key}/features`));
    }
  } catch (err) {
    void vscode.window.showErrorMessage(`FlagLens could not publish code references: ${describe(err)}`);
  }
}
