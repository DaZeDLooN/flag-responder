// Thin client for the Flagsmith Admin (management) API.
// Works against any instance: self-hosted, private cloud or SaaS.

export interface Project {
  id: number;
  name: string;
  organisation: number;
  hide_disabled_flags?: boolean | null;
}

export interface Environment {
  id: number;
  name: string;
  api_key: string;
  project: number;
  use_v2_feature_versioning?: boolean;
  /** When on, Flagsmith leaves disabled flags out of what it serves to users. */
  hide_disabled_flags?: boolean | null;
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
  /** An A/B test the kill switch paused and/or took traffic away from, to put back on restore. */
  pausedExperiment?: { id: number; name: string; paused: boolean; trafficOff: boolean };
  /** Writes Flagsmith refused. The rest still went through, so as much as possible is off (or back on). */
  problems?: string[];
  /** A/B test system segments ("experiment-<id>-rollout") that were on and left to the experiment API. */
  testSegments?: string[];
}

/** A short, readable reason for a failed request. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const body = (err.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
    return `Flagsmith answered ${err.status}${body ? ` (${body})` : ''}`;
  }
  return err instanceof Error ? err.message : String(err);
}

/** Flagsmith Experimentation serves a test through a system segment named "experiment-<id>-rollout". */
export function isExperimentSegment(link: FeatureSegment | undefined): boolean {
  return !!link && /^experiment-\d+-rollout$/.test(link.segment_name ?? '');
}

function isIdentityState(s: FeatureState): boolean {
  return idOf(s.identity) !== undefined;
}

function isSegmentState(s: FeatureState): boolean {
  return !isIdentityState(s) && idOf(s.feature_segment) !== undefined;
}

/** A Flagsmith Experimentation A/B test on a multivariate flag, scoped to one environment. */
export interface Experiment {
  id: number;
  feature: number | { id: number; name: string };
  name: string;
  hypothesis?: string;
  status: 'created' | 'running' | 'paused' | 'completed' | string;
  metrics?: { metric: number; metric_name?: string; direction?: string; expected_direction?: string }[];
  experiment_rollout?: {
    enabled: boolean;
    rollout_percentage: number;
    feature_state_value?: unknown;
    multivariate_feature_state_values?: { multivariate_feature_option: number; percentage_allocation: number }[];
  };
  started_at?: string | null;
}

export interface VariantInference {
  lift: number;
  ci_low: number;
  ci_high: number;
  chance_to_win: number;
}

/** The latest computed results of an experiment: per metric, per variant counts and inference. */
export interface ExperimentResults {
  as_of: string | null;
  metrics: {
    metric_id: number;
    variants: Record<string, { n: number; sum: number }>;
    inference: Record<string, VariantInference | null>;
  }[];
}

/** The leading variant of an experiment's first metric, in words: "one_page +48%, 93% chance to win". */
export function leadingVariant(results: ExperimentResults | undefined): { variant: string; text: string } | undefined {
  const metric = results?.metrics[0];
  if (!metric) {
    return undefined;
  }
  const best = Object.entries(metric.inference)
    .filter((e): e is [string, VariantInference] => !!e[1])
    .sort((a, b) => b[1].chance_to_win - a[1].chance_to_win)[0];
  if (!best) {
    return undefined;
  }
  const [variant, inf] = best;
  const lift = `${inf.lift >= 0 ? '+' : ''}${Math.round(inf.lift * 100)}%`;
  return { variant, text: `${variant} ${lift}, ${Math.round(inf.chance_to_win * 100)}% chance to win` };
}

/** One flag as Flagsmith's own evaluation serves it to one user. */
export interface EvaluatedFlag {
  feature: { id: number; name: string };
  enabled: boolean;
  feature_state_value: string | number | boolean | null;
  reason?: string;
  metadata?: { experiment?: { id: number; name: string; in_experiment?: boolean } };
}

export interface Trait {
  trait_key: string;
  trait_value: string | number | boolean;
}

/** "TARGETING_MATCH; segment=internal_staff" -> "segment internal_staff", and so on. */
export function explainReason(reason: string | undefined): string {
  if (!reason) {
    return 'the environment default';
  }
  const segment = /segment=([^;]+)/.exec(reason);
  if (segment) {
    return `segment ${segment[1].trim()}`;
  }
  if (/IDENTITY_OVERRIDE/.test(reason)) {
    return 'an identity override for this user';
  }
  const split = /SPLIT;?\s*weight=([\d.]+)/.exec(reason);
  if (split) {
    return `a ${split[1]}% split`;
  }
  if (/^DEFAULT/.test(reason)) {
    return 'the environment default';
  }
  return reason.toLowerCase();
}

/** Parses "priya@example.com email=priya@example.com plan=pro" into an identifier and traits. */
export function parseUserSpec(input: string): { identifier: string; traits: Trait[] } | undefined {
  const parts = input.trim().split(/\s+/).filter(Boolean);
  if (!parts.length || parts[0].includes('=')) {
    return undefined;
  }
  const traits: Trait[] = [];
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i <= 0) {
      return undefined;
    }
    const raw = p.slice(i + 1);
    // Numbers become numbers for numeric segment rules; "007" or a zip code like "01234" stays text.
    const value = /^-?(0|[1-9]\d*)(\.\d+)?$/.test(raw) ? Number(raw) : raw === 'true' ? true : raw === 'false' ? false : raw;
    traits.push({ trait_key: p.slice(0, i), trait_value: value });
  }
  if (parts[0].includes('@') && !traits.some((t) => t.trait_key === 'email')) {
    traits.push({ trait_key: 'email', trait_value: parts[0] });
  }
  return { identifier: parts[0], traits };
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
    const anySegments = targets.filter((s) => isSegmentState(s));
    const fallback = targets.find((s) => !isIdentityState(s) && !isSegmentState(s));
    const links = anySegments.length ? (knownLinks ?? (await this.listFeatureSegments(env.id, featureId))) : [];
    const linkOf = new Map(links.map((l) => [l.id, l]));
    // An A/B test's override sits on a system segment that only the experiment API may change.
    const segments = anySegments.filter((s) => !isExperimentSegment(linkOf.get(idOf(s.feature_segment)!)));

    const testSegments = anySegments
      .map((s) => linkOf.get(idOf(s.feature_segment)!))
      .filter((l): l is FeatureSegment => isExperimentSegment(l))
      .map((l) => l.segment_name!);
    // Keep going past a refused write: in an incident, everything that can be turned off should be.
    const problems: string[] = [];
    let defaultDone = false;
    let segmentsDone: FeatureState[] = [];
    if (env.use_v2_feature_versioning) {
      // Versioned environments change the default and segment overrides through one new version.
      if (fallback || segments.length) {
        try {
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
          defaultDone = !!fallback;
          segmentsDone = segments;
        } catch (err) {
          problems.push(`the default and segment overrides (new version): ${errorText(err)}`);
        }
      }
    } else {
      if (fallback) {
        try {
          await this.request('PATCH', `/environments/${env.api_key}/featurestates/${fallback.id}/`, { enabled });
          defaultDone = true;
        } catch (err) {
          problems.push(`the default: ${errorText(err)}`);
        }
      }
      for (const s of segments) {
        try {
          await this.request('PUT', `/features/featurestates/${s.id}/`, {
            enabled,
            feature: featureId,
            environment: env.id,
            feature_segment: idOf(s.feature_segment),
            feature_state_value: s.feature_state_value,
          });
          segmentsDone.push(s);
        } catch (err) {
          const link = linkOf.get(idOf(s.feature_segment)!);
          problems.push(`segment ${link?.segment_name ?? idOf(s.feature_segment)}: ${errorText(err)}`);
        }
      }
    }
    const identitiesDone: FeatureState[] = [];
    for (const s of identities) {
      try {
        await this.request('PATCH', `/environments/${env.api_key}/identities/${idOf(s.identity)}/featurestates/${s.id}/`, {
          enabled,
        });
        identitiesDone.push(s);
      } catch (err) {
        problems.push(`identity override ${idOf(s.identity)}: ${errorText(err)}`);
      }
    }
    const segmentLinks = segmentsDone.map((s) => linkOf.get(idOf(s.feature_segment)!)).filter((l): l is FeatureSegment => !!l);
    return {
      default: defaultDone,
      segments: segmentsDone.length,
      identities: identitiesDone.length,
      segmentIds: segmentLinks.map((l) => l.segment),
      segmentNames: segmentLinks.map((l) => l.segment_name ?? `segment ${l.segment}`),
      identityIds: identitiesDone.map((s) => idOf(s.identity)!),
      problems,
      testSegments,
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

  /** Experiments in one environment. Throws ApiError 403 when Experimentation is switched off. */
  listExperiments(env: Environment): Promise<Experiment[]> {
    return this.list<Experiment>(`/environments/${env.api_key}/experiments/?page_size=100`);
  }

  async experimentResults(env: Environment, id: number): Promise<ExperimentResults | undefined> {
    const data = await this.request<{ results: { as_of: string | null; payload: { metrics: ExperimentResults['metrics'] } | null } | null }>(
      'GET',
      `/environments/${env.api_key}/experiments/${id}/results/`,
    );
    return data.results?.payload ? { as_of: data.results.as_of, metrics: data.results.payload.metrics } : undefined;
  }

  getExperiment(env: Environment, id: number): Promise<Experiment> {
    return this.request('GET', `/environments/${env.api_key}/experiments/${id}/`);
  }

  /**
   * Turns an experiment's traffic on or off. Its override lives on a system segment that Flagsmith
   * only lets the experiment's rollout endpoint change (a direct write answers 409).
   */
  async setExperimentTraffic(env: Environment, experiment: Experiment, enabled: boolean): Promise<void> {
    const r = experiment.experiment_rollout;
    if (!r) {
      throw new Error(`Experiment ${experiment.id} has no rollout`);
    }
    await this.request('PATCH', `/environments/${env.api_key}/experiments/${experiment.id}/rollout/`, {
      enabled,
      rollout_percentage: r.rollout_percentage,
      feature_state_value: r.feature_state_value,
      multivariate_feature_state_values: r.multivariate_feature_state_values ?? [],
    });
  }

  /** Pausing stops new users counting towards the results. It does not change who gets the flag. */
  async pauseExperiment(env: Environment, id: number): Promise<void> {
    await this.request('POST', `/environments/${env.api_key}/experiments/${id}/pause/`);
  }

  /** Starts an experiment, or resumes a paused one. */
  async startExperiment(env: Environment, id: number): Promise<void> {
    await this.request('POST', `/environments/${env.api_key}/experiments/${id}/start/`);
  }

  /**
   * Asks Flagsmith which flags one user gets in an environment, and why, using Flagsmith's own
   * evaluation. The identity is transient, so nothing is stored in Flagsmith.
   */
  async evaluateFor(env: Environment, identifier: string, traits: Trait[]): Promise<EvaluatedFlag[]> {
    const res = await fetch(`${this.apiUrl}/identities/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Environment-Key': env.api_key },
      body: JSON.stringify({ identifier, traits, transient: true }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new ApiError(res.status, `POST /identities/ returned ${res.status}: ${text.slice(0, 200)}`);
    }
    return (JSON.parse(text) as { flags: EvaluatedFlag[] }).flags;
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
