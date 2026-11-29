import * as vscode from 'vscode';
import { readGitInfo, repoRelative } from './gitInfo';
import { FlagStore, describe } from './store';
import { UsageIndex } from './usage';

export interface CodeReference {
  feature_name: string;
  file_path: string;
  line_number: number;
}

/**
 * Publishes the workspace scan to Flagsmith's Code References, so the dashboard shows where each flag
 * is used. Flagsmith's own scanner runs in GitHub Actions; this works from any local git checkout.
 */
export async function publishCodeReferences(store: FlagStore, usage: UsageIndex): Promise<void> {
  if (!store.connected || !store.client || !store.project) {
    void vscode.window.showWarningMessage('Connect Flag Responder to Flagsmith first.');
    return;
  }
  const folder = vscode.workspace.workspaceFolders?.[0];
  const info = folder ? await readGitInfo(folder.uri.fsPath) : undefined;
  if (!info) {
    void vscode.window.showWarningMessage('Code References need a git repository with at least one commit.');
    return;
  }
  let repositoryUrl = info.repositoryUrl;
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
  const references: CodeReference[] = [];
  for (const [key, uses] of usage.allKeys()) {
    if (!store.byName.has(key)) {
      continue;
    }
    for (const u of uses) {
      const file = repoRelative(info.root, u.uri.fsPath);
      if (file) {
        references.push({ feature_name: key, file_path: file, line_number: u.range.start.line + 1 });
      }
    }
  }

  const project = store.project;
  const short = info.revision.slice(0, 7);
  const answer = await vscode.window.showInformationMessage(
    `Publish ${references.length} code references for ${new Set(references.map((r) => r.feature_name)).size} flags to "${project.name}"?`,
    {
      modal: true,
      detail: `Repository: ${repositoryUrl}\nCommit: ${short}\nOnly file paths and line numbers are sent, never source code.`,
    },
    'Publish',
  );
  if (answer !== 'Publish') {
    return;
  }
  try {
    await store.client.uploadCodeReferences(project.id, {
      repository_url: repositoryUrl,
      revision: info.revision,
      code_references: references,
    });
    const open = await vscode.window.showInformationMessage(
      `Published ${references.length} code references at ${short}. Open a flag in Flagsmith to see them.`,
      'Open Flagsmith',
    );
    if (open && store.dashboardUrl) {
      void vscode.env.openExternal(
        vscode.Uri.parse(`${store.dashboardUrl}/project/${project.id}/environment/${store.activeEnvironment!.api_key}/features`),
      );
    }
  } catch (err) {
    void vscode.window.showErrorMessage(`Flag Responder could not publish code references: ${describe(err)}`);
  }
}
