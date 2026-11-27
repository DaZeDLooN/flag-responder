// Thin client for the Flagsmith Admin (management) API.
// Works against any instance: self-hosted, private cloud or SaaS.

export interface Project {
  id: number;
  name: string;
  organisation: number;
}

export interface Environment {
  id: number;
  name: string;
  api_key: string;
  project: number;
  use_v2_feature_versioning?: boolean;
}

export interface Tag {
  id: number;
  label: string;
  color?: string;
  type?: string;
  is_system_tag?: boolean;
}

export interface Feature {
  id: number;
  name: string;
  type?: string;
  description?: string | null;
  default_enabled?: boolean;
  initial_value?: unknown;
  tags?: number[];
  created_date?: string;
  is_archived?: boolean;
}

export interface FeatureState {
  id: number;
  feature: number;
  enabled: boolean;
  feature_state_value: unknown;
  identity?: unknown;
  feature_segment?: unknown;
  environment?: number;
  updated_at?: string;
}

export interface FeatureHealthEvent {
  id: number;
  created_at: string;
  environment: number | null;
  feature: number;
  provider_name: string | null;
  type: 'UNHEALTHY' | 'HEALTHY';
  reason?: { text_blocks?: { text: string; title?: string }[]; url_blocks?: { url: string; title?: string }[] } | null;
}

export interface CodeReferenceScan {
  repository_url: string;
  revision: string;
  code_references: { feature_name: string; file_path: string; line_number: number }[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly body?: string,
  ) {
    super(message);
  }
}

type Scheme = 'Api-Key' | 'Token';

/** Normalises "http://localhost:8000", ".../api/v1" or ".../api/v1/" to ".../api/v1". */
export function normaliseApiUrl(input: string): string {
  let url = input.trim().replace(/\/+$/, '');
  if (!/\/api\/v1$/.test(url)) {
    url = `${url}/api/v1`;
  }
  return url;
}

/** The dashboard lives at the same origin as the API on a default self-hosted install. */
export function dashboardBase(apiUrl: string): string {
  return apiUrl.replace(/\/api\/v1$/, '');
}

export class FlagsmithClient {
  private scheme: Scheme = 'Api-Key';
  private schemeConfirmed = false;

  constructor(
    public readonly apiUrl: string,
    private readonly key: string,
  ) {}

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = path.startsWith('http') ? path : `${this.apiUrl}${path}`;
    const res = await fetch(url, {
      method,
      headers: {
        Authorization: `${this.scheme} ${this.key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });

    // Organisation API keys use "Api-Key", personal tokens use "Token".
    // Try the other scheme once before giving up.
    if ((res.status === 401 || res.status === 403) && !this.schemeConfirmed) {
      this.scheme = this.scheme === 'Api-Key' ? 'Token' : 'Api-Key';
      this.schemeConfirmed = true;
      return this.request<T>(method, path, body);
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new ApiError(res.status, `${method} ${path} failed with ${res.status}`, text);
    }
    this.schemeConfirmed = true;
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }

  /** Handles both plain arrays and DRF-style paginated responses. */
  private async list<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = path;
    for (let page = 0; next && page < 50; page++) {
      const data: unknown = await this.request<unknown>('GET', next);
      if (Array.isArray(data)) {
        return data as T[];
      }
      const paged = data as { results?: T[]; next?: string | null };
      out.push(...(paged.results ?? []));
      next = paged.next ?? null;
    }
    return out;
  }

  listProjects(): Promise<Project[]> {
    return this.list<Project>('/projects/');
  }

  listEnvironments(projectId: number): Promise<Environment[]> {
    return this.list<Environment>(`/environments/?project=${projectId}`);
  }

  listFeatures(projectId: number): Promise<Feature[]> {
    return this.list<Feature>(`/projects/${projectId}/features/?page_size=999`);
  }

  listTags(projectId: number): Promise<Tag[]> {
    return this.list<Tag>(`/projects/${projectId}/tags/`);
  }

  /** Environment-default feature states only (no identity or segment overrides). */
  async listFeatureStates(environmentKey: string): Promise<FeatureState[]> {
    const all = await this.list<FeatureState>(
      `/environments/${environmentKey}/featurestates/?page_size=999`,
    );
    return all.filter((s) => !s.identity && !s.feature_segment);
  }

  async setEnabled(env: Environment, state: FeatureState, enabled: boolean): Promise<void> {
    if (env.use_v2_feature_versioning) {
      // Versioned environments only accept changes as a new published version.
      await this.request('POST', `/environments/${env.id}/features/${state.feature}/versions/`, {
        publish_immediately: true,
        feature_states_to_update: [
          { feature_segment: null, enabled, feature_state_value: toStateValue(state.feature_state_value) },
        ],
      });
      return;
    }
    await this.request('PATCH', `/environments/${env.api_key}/featurestates/${state.id}/`, { enabled });
  }

  listHealthEvents(projectId: number): Promise<FeatureHealthEvent[]> {
    return this.list<FeatureHealthEvent>(`/projects/${projectId}/feature-health/events/`);
  }

  /** Feeds Flagsmith's Code References with a scan done locally, from any repository. */
  uploadCodeReferences(projectId: number, scan: CodeReferenceScan): Promise<unknown> {
    return this.request('POST', `/projects/${projectId}/code-references/`, { vcs_provider: 'github', ...scan });
  }

  createFeature(projectId: number, name: string, description?: string): Promise<Feature> {
    return this.request<Feature>('POST', `/projects/${projectId}/features/`, {
      name,
      description: description ?? 'Created from VS Code with FlagLens',
      default_enabled: false,
      initial_value: null,
    });
  }
}

function toStateValue(value: unknown): Record<string, unknown> {
  if (typeof value === 'boolean') {
    return { type: 'bool', boolean_value: value };
  }
  if (typeof value === 'number' && Number.isInteger(value)) {
    return { type: 'int', integer_value: value };
  }
  return { type: 'unicode', string_value: value === null || value === undefined ? null : String(value) };
}
