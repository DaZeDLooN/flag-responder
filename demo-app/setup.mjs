// One-command setup for the Flag Responder demo on a fresh self-hosted Flagsmith.
// Creates the admin account (or logs in), an organisation, the "Flag Responder Demo" project with
// Development and Production environments and an organisation API key, then seeds the demo flags.
//
// Usage, from demo-app, after `docker compose -p flag-responder up -d` in ../self-hosted:
//   node setup.mjs
// Optional settings: FLAGSMITH_URL (default http://localhost:8000),
// FLAGSMITH_ADMIN_EMAIL (default admin@example.com) and FLAGSMITH_ADMIN_PASSWORD
// (default: a random password, printed at the end). Set both to reuse an existing account.

import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = (process.env.FLAGSMITH_URL ?? 'http://localhost:8000').replace(/\/+$/, '');
const email = process.env.FLAGSMITH_ADMIN_EMAIL ?? 'admin@example.com';
const password = process.env.FLAGSMITH_ADMIN_PASSWORD ?? `Fl-${randomBytes(12).toString('base64url')}`;
const projectName = process.argv[2] ?? 'Flag Responder Demo';
const organisationName = 'Flag Responder Demo';
const here = dirname(fileURLToPath(import.meta.url));

async function api(method, path, body, auth) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${method} ${path} returned ${res.status}: ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : undefined;
}

async function list(path, auth) {
  const data = await api('GET', path, undefined, auth);
  return Array.isArray(data) ? data : data.results;
}

async function waitForFlagsmith() {
  process.stdout.write(`Waiting for Flagsmith at ${base} `);
  for (let i = 0; i < 90; i++) {
    try {
      const res = await fetch(`${base}/health/readiness/`);
      if (res.ok) {
        console.log('ready.');
        return;
      }
    } catch {
      // Not listening yet.
    }
    process.stdout.write('.');
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Flagsmith is not answering at ${base}. Run "docker compose -p flag-responder up -d" in ../self-hosted first.`);
}

/** Signs up the admin account, or logs in when FLAGSMITH_ADMIN_PASSWORD is set for an existing one. */
async function signIn() {
  try {
    const user = await api('POST', '/auth/users/', {
      email,
      password,
      re_password: password,
      first_name: 'Flag Responder',
      last_name: 'Demo',
    });
    console.log(`Created the account ${email}.`);
    return `Token ${user.key}`;
  } catch (err) {
    if (!process.env.FLAGSMITH_ADMIN_PASSWORD) {
      throw new Error(
        `Could not create ${email}: ${err.message}\n` +
          'If that account already exists, set FLAGSMITH_ADMIN_EMAIL and FLAGSMITH_ADMIN_PASSWORD and run again.',
      );
    }
    const login = await api('POST', '/auth/login/', { email, password });
    console.log(`Logged in as ${email}.`);
    return `Token ${login.key}`;
  }
}

async function main() {
  await waitForFlagsmith();
  const token = await signIn();

  let organisation = (await list('/organisations/', token))[0];
  if (!organisation) {
    organisation = await api('POST', '/organisations/', { name: organisationName }, token);
    console.log(`Created the organisation "${organisation.name}".`);
  }

  let project = (await list('/projects/', token)).find((p) => p.name === projectName && p.organisation === organisation.id);
  if (!project) {
    project = await api('POST', '/projects/', { name: projectName, organisation: organisation.id }, token);
    console.log(`Created the project "${projectName}".`);
  }

  // Projects created through the API start without environments.
  const environments = await list(`/environments/?project=${project.id}`, token);
  for (const name of ['Development', 'Production']) {
    if (!environments.some((e) => e.name === name)) {
      await api('POST', '/environments/', { name, project: project.id }, token);
      console.log(`Created the ${name} environment.`);
    }
  }

  const { key } = await api(
    'POST',
    `/organisations/${organisation.id}/master-api-keys/`,
    { name: `Flag Responder demo ${new Date().toISOString().slice(0, 10)}`, is_admin: true },
    token,
  );
  console.log('Created an organisation API key.\n');

  const seed = spawnSync(process.execPath, [join(here, 'seed.mjs'), projectName], {
    stdio: 'inherit',
    env: { ...process.env, FLAGSMITH_URL: base, FLAGSMITH_API_KEY: key },
  });
  if (seed.status !== 0) {
    throw new Error('Seeding the demo flags failed; see the output above.');
  }

  console.log(`
Flag Responder demo is ready.

  Dashboard  ${base}   (log in as ${email}, password ${password})
  API key    ${key}

Next:
  1. Install Flag Responder and open this demo-app folder in VS Code.
  2. Run "Flag Responder: Connect to Flagsmith", keep ${base} and paste the API key.
  3. For the incident demo, put the key in your shell, then run: node simulate-incident.mjs unhealthy
       macOS/Linux:       export FLAGSMITH_API_KEY=${key}
       Windows PowerShell: $env:FLAGSMITH_API_KEY="${key}"

Keep the key and password private: anyone with them can change your flags.`);
}

main().catch((err) => {
  console.error(`\nSetup failed: ${err.message}`);
  process.exit(1);
});
