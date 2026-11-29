#!/usr/bin/env node
// Flag Responder CLI: the same flag checks as the editor, for any CI system (GitHub Actions, GitLab CI,
// Bitbucket, Jenkins) and any Flagsmith instance, self-hosted or SaaS.
//
//   flag-responder scan                  list flag keys found in code (offline)
//   flag-responder check                 compare code with Flagsmith; exit 1 on problems
//   flag-responder publish-refs          send code references to Flagsmith from any git repository
//
// Configuration: FLAGSMITH_URL (default http://localhost:8000), FLAGSMITH_API_KEY (organisation key),
// FLAGSMITH_PROJECT (name or id). Flags override: --url --project --dir --fail-on --repo-url --format.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { Environment, FeatureState, FlagsmithClient, normaliseApiUrl } from './api';
import { readGitInfo, repoRelative } from './gitInfo';
import { Finding, Location, buildReport } from './report';
import { compileExtraPatterns, scanText } from './scanner';

const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.py', '.go', '.java', '.kt', '.kts', '.cs', '.rb', '.php', '.swift', '.dart', '.rs']);
const SKIP = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', 'venv', '.venv', '__pycache__', 'vendor', 'target']);

type Args = Record<string, string | boolean>;

function parseArgs(argv: string[]): { command: string; args: Args } {
  const [command = 'help', ...rest] = argv;
  const args: Args = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2);
      if (v !== undefined) {
        args[k] = v;
      } else if (rest[i + 1] && !rest[i + 1].startsWith('--')) {
        args[k] = rest[++i];
      } else {
        args[k] = true;
      }
    }
  }
  return { command, args };
}

export function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name)) {
      continue;
    }
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else if (EXTENSIONS.has(extname(name)) && st.size < 1_000_000) {
      out.push(full);
    }
  }
  return out;
}

export function scanDirectory(dir: string, extra: RegExp[] = []): Map<string, (Location & { abs: string })[]> {
  const usages = new Map<string, (Location & { abs: string })[]>();
  for (const file of walk(dir)) {
    const text = readFileSync(file, 'utf8');
    const refs = scanText(text, extra);
    if (!refs.length) {
      continue;
    }
    const lineStarts = [0];
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) {
        lineStarts.push(i + 1);
      }
    }
    for (const r of refs) {
      let line = 0;
      while (line + 1 < lineStarts.length && lineStarts[line + 1] <= r.start) {
        line++;
      }
      const list = usages.get(r.key) ?? [];
      list.push({ file: relative(dir, file).replace(/\\/g, '/'), abs: file, line: line + 1, strong: r.strong });
      usages.set(r.key, list);
    }
  }
  return usages;
}

function fail(message: string): never {
  console.error(`flag-responder: ${message}`);
  process.exit(2);
}

async function connect(args: Args) {
  const url = normaliseApiUrl(String(args.url ?? process.env.FLAGSMITH_URL ?? 'http://localhost:8000'));
  const key = process.env.FLAGSMITH_API_KEY;
  if (!key) {
    fail('set FLAGSMITH_API_KEY to an organisation API key.');
  }
  const client = new FlagsmithClient(url, key);
  const wanted = String(args.project ?? process.env.FLAGSMITH_PROJECT ?? '');
  const projects = await client.listProjects();
  const project = wanted
    ? projects.find((p) => p.name === wanted || String(p.id) === wanted)
    : projects.length === 1
      ? projects[0]
      : undefined;
  if (!project) {
    fail(wanted ? `project "${wanted}" not found on ${url}.` : `several projects on ${url}; pass --project.`);
  }
  return { client, project, url };
}

function print(findings: Finding[], format: string): void {
  const ci = format === 'github' || (format === 'auto' && process.env.GITHUB_ACTIONS === 'true');
  const labels: Record<Finding['kind'], string> = { missing: 'Missing in Flagsmith', unhealthy: 'Unhealthy', stale: 'Stale but still in code', unreferenced: 'Not referenced in code' };
  if (format === 'json') {
    console.log(JSON.stringify(findings, null, 2));
    return;
  }
  for (const kind of ['missing', 'unhealthy', 'stale', 'unreferenced'] as const) {
    const group = findings.filter((f) => f.kind === kind);
    if (!group.length) {
      continue;
    }
    console.log(`\n${labels[kind]} (${group.length})`);
    for (const f of group) {
      console.log(`  ${f.message}`);
      for (const l of f.locations) {
        console.log(`    ${l.file}:${l.line}`);
        if (ci && kind !== 'unreferenced') {
          const level = kind === 'missing' || kind === 'unhealthy' ? 'error' : 'warning';
          console.log(`::${level} file=${l.file},line=${l.line},title=Flag Responder ${labels[kind]}::${f.message}`);
        }
      }
    }
  }
}

async function main(): Promise<void> {
  const { command, args } = parseArgs(process.argv.slice(2));
  const dir = resolve(String(args.dir ?? '.'));
  const extra = compileExtraPatterns(String(args.pattern ?? '') ? [String(args.pattern)] : []);

  if (command === 'scan') {
    const usages = scanDirectory(dir, extra);
    for (const [key, locs] of [...usages.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      console.log(`${key}  (${locs.map((l) => `${l.file}:${l.line}`).join(', ')})`);
    }
    return;
  }

  if (command === 'check') {
    const { client, project, url } = await connect(args);
    const [features, tags, environments, health] = await Promise.all([
      client.listFeatures(project.id),
      client.listTags(project.id).catch(() => []),
      client.listEnvironments(project.id),
      client.listHealthEvents(project.id).catch(() => []),
    ]);
    const states = new Map<string, Map<number, FeatureState>>();
    await Promise.all(
      environments.map(async (e: Environment) => {
        states.set(e.api_key, new Map((await client.listFeatureStates(e.api_key)).map((s) => [s.feature, s])));
      }),
    );
    const usages = scanDirectory(dir, extra);
    const findings = buildReport(usages, { features, tags, environments, states, health });
    console.log(`Flag Responder: ${usages.size} flag keys in code, ${features.length} flags in "${project.name}" on ${url}`);
    print(findings, String(args.format ?? 'auto'));
    const failOn = String(args['fail-on'] ?? 'missing').split(',').map((s) => s.trim());
    const failing = findings.filter((f) => failOn.includes(f.kind));
    if (failing.length) {
      console.error(`\nflag-responder check failed: ${failing.length} finding(s) in ${failOn.join(', ')}.`);
      process.exit(1);
    }
    console.log('\nflag-responder check passed.');
    return;
  }

  if (command === 'publish-refs') {
    const { client, project } = await connect(args);
    const git = await readGitInfo(dir);
    if (!git) {
      fail(`${dir} is not inside a git repository with at least one commit.`);
    }
    const repositoryUrl = String(args['repo-url'] ?? git.repositoryUrl ?? '');
    if (!repositoryUrl) {
      fail('no git remote found; pass --repo-url.');
    }
    const flagNames = new Set((await client.listFeatures(project.id)).map((f) => f.name));
    const references = [];
    for (const [key, locs] of scanDirectory(dir, extra)) {
      if (!flagNames.has(key)) {
        continue;
      }
      for (const l of locs) {
        const file = repoRelative(git.root, l.abs);
        if (file) {
          references.push({ feature_name: key, file_path: file, line_number: l.line });
        }
      }
    }
    await client.uploadCodeReferences(project.id, { repository_url: repositoryUrl, revision: git.revision, code_references: references });
    console.log(`Published ${references.length} code references for ${repositoryUrl} at ${git.revision.slice(0, 7)} to "${project.name}".`);
    return;
  }

  console.log(`Flag Responder CLI

  flag-responder scan          [--dir .]                         list flag keys in code (no network)
  flag-responder check         [--dir .] [--project NAME|ID]     compare code with Flagsmith
                         [--fail-on missing,unhealthy,stale] [--format auto|text|json|github]
  flag-responder publish-refs  [--dir .] [--project NAME|ID] [--repo-url URL]

Environment: FLAGSMITH_URL (default http://localhost:8000), FLAGSMITH_API_KEY, FLAGSMITH_PROJECT`);
}

if (require.main === module) {
  main().catch((err: unknown) => {
    const e = err as { message?: string; body?: string };
    fail(`${e.message ?? String(err)}${e.body ? `: ${e.body.slice(0, 200)}` : ''}`);
  });
}
