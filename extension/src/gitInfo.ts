// Reads repository facts straight from git, so Flag Responder and the CLI agree on paths and commits
// regardless of editor state.
import { execFile } from 'node:child_process';
import { toHttpsRepoUrl } from './gitUrl';

export interface GitInfo {
  root: string;
  revision: string;
  repositoryUrl?: string;
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, windowsHide: true, timeout: 10_000 }, (err, stdout) => {
      if (err) {
        reject(err);
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

/** Returns undefined when cwd is not inside a git repository with at least one commit. */
export async function readGitInfo(cwd: string): Promise<GitInfo | undefined> {
  try {
    const root = await git(cwd, ['rev-parse', '--show-toplevel']);
    const revision = await git(cwd, ['rev-parse', 'HEAD']);
    let remote = '';
    try {
      remote = await git(cwd, ['remote', 'get-url', 'origin']);
    } catch {
      const remotes = (await git(cwd, ['remote'])).split(/\s+/).filter(Boolean);
      if (remotes[0]) {
        remote = await git(cwd, ['remote', 'get-url', remotes[0]]);
      }
    }
    return { root, revision, repositoryUrl: remote ? toHttpsRepoUrl(remote) : undefined };
  } catch {
    return undefined;
  }
}

/** Path of a file relative to the repository root, with forward slashes. */
export function repoRelative(root: string, file: string): string | undefined {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '');
  const r = norm(root);
  const f = norm(file);
  const same = process.platform === 'win32' ? f.toLowerCase().startsWith(r.toLowerCase() + '/') : f.startsWith(r + '/');
  return same ? f.slice(r.length + 1) : undefined;
}
