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

/** A segment override's link between a flag, a segment and an environment. */
export interface FeatureSegment {
  id: number;
  segment: number;
  segment_name?: string;
  priority?: number;
}

export interface OverrideCounts {
  segments: number;
  identities: number;
}

/**
 * What the kill switch turned off (or a restore turned back on), by keys that stay stable across
 * feature versions: segment ids and identity ids, not feature-state ids.
 */
export interface KillResult {
  default: boolean;
  segments: number;
  identities: number;
  segmentIds: number[];
  segmentNames: string[];
  identityIds: number[];
}

function isIdentityState(s: FeatureState): boolean {
  return idOf(s.identity) !== undefined;
}

function isSegmentState(s: FeatureState): boolean {
  return !isIdentityState(s) && idOf(s.feature_segment) !== undefined;
}

/** Flagsmith returns related objects either as an id or as an object with an id. */
export function idOf(value: unknown): number | undefined {
  if (typeof value === 'number') {
    return value;
  }
  if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'number') {
    return (value as { id: number }).id;
  }
  return undefined;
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

  /** Segment and identity override counts for every flag in one environment, in one request. */
  async listOverrideCounts(projectId: number, environmentId: number): Promise<Map<number, OverrideCounts>> {
    const list = await this.list<{ id: number; num_segment_overrides?: number | null; num_identity_overrides?: number | null }>(
      `/projects/${projectId}/features/?environment=${environmentId}&page_size=999`,
    );
    return new Map(
      list.map((f) => [f.id, { segments: f.num_segment_overrides ?? 0, identities: f.num_identity_overrides ?? 0 }]),
    );
  }

  /** One flag's environment default plus every segment and identity override in an environment. */
  listAllStates(environmentId: number, featureId: number): Promise<FeatureState[]> {
    return this.list<FeatureState>(`/features/featurestates/?environment=${environmentId}&feature=${featureId}`);
  }

  listFeatureSegments(environmentId: number, featureId: number): Promise<FeatureSegment[]> {
    return this.list<FeatureSegment>(`/features/feature-segments/?environment=${environmentId}&feature=${featureId}`);
  }

  /**
   * Turns a flag off for everyone in one environment: the default, every segment override and
   * every identity override, because Flagsmith evaluates identity overrides first, then segment
   * overrides, then the default. Turning off only the default leaves overridden users on the
   * broken path. Request shapes verified against Flagsmith 2.295.2, with and without v2 versioning.
   */
  async turnOffEverywhere(env: Environment, featureId: number): Promise<KillResult> {
    const on = (await this.listAllStates(env.id, featureId)).filter((s) => s.enabled);
    return this.writeStates(env, featureId, on, false);
  }

  /**
   * Undoes a kill switch: turns back on exactly what it turned off (the default, the same segment
   * overrides and the same identity overrides), and nothing else. States that are already on stay
   * as they are, and overrides deleted since are skipped.
   */
  async restore(env: Environment, featureId: number, plan: KillResult): Promise<KillResult> {
    const states = await this.listAllStates(env.id, featureId);
    const hasSegments = states.some((s) => isSegmentState(s));
    const links = hasSegments && plan.segmentIds.length ? await this.listFeatureSegments(env.id, featureId) : [];
    const segmentOf = new Map(links.map((l) => [l.id, l.segment]));
    const targets = states.filter((s) => {
      if (s.enabled) {
        return false;
      }
      if (isIdentityState(s)) {
        return plan.identityIds.includes(idOf(s.identity)!);
      }
      if (isSegmentState(s)) {
        return plan.segmentIds.includes(segmentOf.get(idOf(s.feature_segment)!) ?? -1);
      }
      return plan.default;
    });
    return this.writeStates(env, featureId, targets, true, links);
  }

  /** Sets `enabled` on the given states of one flag, through the API each kind of state needs. */
  private async writeStates(
    env: Environment,
    featureId: number,
    targets: FeatureState[],
    enabled: boolean,
    knownLinks?: FeatureSegment[],
  ): Promise<KillResult> {
    const identities = targets.filter((s) => isIdentityState(s));
    const segments = targets.filter((s) => isSegmentState(s));
    const fallback = targets.find((s) => !isIdentityState(s) && !isSegmentState(s));
    const links = segments.length ? (knownLinks ?? (await this.listFeatureSegments(env.id, featureId))) : [];
    const linkOf = new Map(links.map((l) => [l.id, l]));

    if (env.use_v2_feature_versioning) {
      // Versioned environments change the default and segment overrides through one new version.
      if (fallback || segments.length) {
        await this.request('POST', `/environments/${env.id}/features/${featureId}/versions/`, {
          publish_immediately: true,
          feature_states_to_update: [
            ...(fallback ? [{ feature_segment: null, enabled, feature_state_value: fallback.feature_state_value }] : []),
            ...segments.map((s) => ({
              feature_segment: { segment: linkOf.get(idOf(s.feature_segment)!)?.segment },
              enabled,
              feature_state_value: s.feature_state_value,
            })),
          ],
        });
      }
    } else {
      if (fallback) {
        await this.request('PATCH', `/environments/${env.api_key}/featurestates/${fallback.id}/`, { enabled });
      }
      for (const s of segments) {
        await this.request('PUT', `/features/featurestates/${s.id}/`, {
          enabled,
          feature: featureId,
          environment: env.id,
          feature_segment: idOf(s.feature_segment),
          feature_state_value: s.feature_state_value,
        });
      }
    }
    for (const s of identities) {
      await this.request('PATCH', `/environments/${env.api_key}/identities/${idOf(s.identity)}/featurestates/${s.id}/`, {
        enabled,
      });
    }
    const segmentLinks = segments.map((s) => linkOf.get(idOf(s.feature_segment)!)).filter((l): l is FeatureSegment => !!l);
    return {
      default: !!fallback,
      segments: segments.length,
      identities: identities.length,
      segmentIds: segmentLinks.map((l) => l.segment),
      segmentNames: segmentLinks.map((l) => l.segment_name ?? `segment ${l.segment}`),
      identityIds: identities.map((s) => idOf(s.identity)!),
    };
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

  /** Feature Health providers of a project, each with its webhook URL. */
  listHealthProviders(projectId: number): Promise<{ name: string; webhook_url: string }[]> {
    return this.list<{ name: string; webhook_url: string }>(`/projects/${projectId}/feature-health/providers/`);
  }

  /** Creates a Feature Health provider. "Grafana" accepts Prometheus Alertmanager webhooks. */
  createHealthProvider(projectId: number, name: string): Promise<{ name: string; webhook_url: string }> {
    return this.request('POST', `/projects/${projectId}/feature-health/providers/`, { name });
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
      description: description ?? 'Created from VS Code with Flag Responder',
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
