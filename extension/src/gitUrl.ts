/** git@host:owner/repo.git and https://host/owner/repo.git -> https://host/owner/repo */
export function toHttpsRepoUrl(remote: string): string | undefined {
  const ssh = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (ssh) {
    return `https://${ssh[1]}/${ssh[2]}`;
  }
  const http = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(remote.trim());
  if (http) {
    return `https://${http[1]}/${http[2]}`;
  }
  return undefined;
}
