import * as vscode from 'vscode';
import {
  ApiError,
  Environment,
  Experiment,
  ExperimentResults,
  Feature,
  FeatureHealthEvent,
  FeatureState,
  FlagsmithClient,
  KillResult,
  OverrideCounts,
  Project,
  Tag,
  dashboardBase,
  idOf,
} from './api';
import { LiveDetail, isLive, liveDetailFrom } from './incident';
import { changeVsAlert } from './timing';

export interface SavedConnection {
  apiUrl: string;
  projectId: number;
  environmentKey: string;
}

const CONNECTION_KEY = 'flaglens.connection';
const RESTORE_KEY = 'flaglens.restorePlans';

/** What a kill switch turned off, and when. */
export interface RestorePlan extends KillResult {
  at: string;
}
const secretKeyFor = (apiUrl: string) => `flaglens.apiKey:${apiUrl}`;

/** Holds everything Flag Responder knows about the connected Flagsmith project. */
export class FlagStore implements vscode.Disposable {
  client?: FlagsmithClient;
  project?: Project;
  environments: Environment[] = [];
  activeEnvironment?: Environment;
  features: Feature[] = [];
  byName = new Map<string, Feature>();
  tags = new Map<number, Tag>();
  /** environment api_key -> feature id -> environment-default state */
  states = new Map<string, Map<number, FeatureState>>();
  /** feature id -> latest health events (one per environment, or project-wide) */
  health = new Map<number, FeatureHealthEvent[]>();
  /** environment api_key -> feature id -> how many segment and identity overrides exist */
  overrideCounts = new Map<string, Map<number, OverrideCounts>>();
  /** "envKey:featureId" -> who still gets an unhealthy flag (fetched only for open alerts) */
  liveDetails = new Map<string, LiveDetail>();
  /** environment api_key -> experiments that are running or paused (Flagsmith Experimentation) */
  experiments = new Map<string, Experiment[]>();
  /** "envKey:experimentId" -> latest computed results */
  experimentResults = new Map<string, ExperimentResults>();
  lastRefreshed?: Date;
  lastError?: string;

  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly incidentEmitter = new vscode.EventEmitter<Incident>();
  /** Fires once for each new unhealthy report from a Feature Health provider. */
  readonly onIncident = this.incidentEmitter.event;
  private readonly recoveryEmitter = new vscode.EventEmitter<Incident>();
  /** Fires once for each new healthy report: an alert that cleared. */
  readonly onRecovered = this.recoveryEmitter.event;
  private seenHealth = new Set<number>();
  private healthPrimed = false;
  private timer?: NodeJS.Timeout;
  private refreshing?: Promise<void>;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: vscode.OutputChannel,
  ) {}

  get connected(): boolean {
    return !!(this.client && this.project && this.activeEnvironment);
  }

  get dashboardUrl(): string | undefined {
    return this.client ? dashboardBase(this.client.apiUrl) : undefined;
  }

  saved(): SavedConnection | undefined {
    return this.context.globalState.get<SavedConnection>(CONNECTION_KEY);
  }

  async storeKey(apiUrl: string, key: string): Promise<void> {
    await this.context.secrets.store(secretKeyFor(apiUrl), key);
  }

  async readKey(apiUrl: string): Promise<string | undefined> {
    return this.context.secrets.get(secretKeyFor(apiUrl));
  }

  /** True while a saved connection exists but has not been re-established yet. */
  reconnecting = false;
  private retryTimer?: NodeJS.Timeout;

  /**
   * Restores the last connection on startup. VS Code starts many extensions at once and a
   * self-hosted instance may still be booting, so retry with backoff, then quietly every minute.
   */
  async restore(): Promise<void> {
    const saved = this.saved();
    if (!saved) {
      return;
    }
    const key = await this.readKey(saved.apiUrl);
    if (!key) {
      return;
    }
    const attempt = async (): Promise<boolean> => {
      if (this.connected) {
        return true;
      }
      try {
        await this.connect(new FlagsmithClient(saved.apiUrl, key), saved.projectId, saved.environmentKey);
        this.reconnecting = false;
        this.lastError = undefined;
        this.fire();
        return true;
      } catch (err) {
        this.lastError = describe(err);
        this.log.appendLine(`[${new Date().toISOString()}] Could not restore connection, will retry: ${this.lastError}`);
        this.fire();
        return false;
      }
    };
    this.reconnecting = true;
    for (const delay of [0, 3000, 10000, 30000]) {
      if (delay) {
        await new Promise((r) => setTimeout(r, delay));
      }
      if (!this.reconnecting) {
        return;
      }
      if (await attempt()) {
        return;
      }
    }
    this.retryTimer = setInterval(() => {
      void attempt().then((ok) => {
        if (ok && this.retryTimer) {
          clearInterval(this.retryTimer);
          this.retryTimer = undefined;
        }
      });
    }, 60_000);
  }

  async connect(client: FlagsmithClient, projectId: number, environmentKey?: string): Promise<void> {
    const projects = await client.listProjects();
    const project = projects.find((p) => p.id === projectId);
    if (!project) {
      throw new Error(`Project ${projectId} was not found on ${client.apiUrl}`);
    }
    const environments = await client.listEnvironments(project.id);
    this.client = client;
    this.project = project;
    this.environments = environments;
    this.activeEnvironment =
      environments.find((e) => e.api_key === environmentKey) ??
      environments.find((e) => /dev/i.test(e.name)) ??
      environments[0];
    await this.persist();
    this.reconnecting = false;
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = undefined;
    }
    await this.refresh();
    this.startPolling();
  }

  async setEnvironment(env: Environment): Promise<void> {
    this.activeEnvironment = env;
    await this.persist();
    this.fire();
  }

  async disconnect(): Promise<void> {
    const saved = this.saved();
    if (saved) {
      await this.context.secrets.delete(secretKeyFor(saved.apiUrl));
    }
    await this.context.globalState.update(CONNECTION_KEY, undefined);
    this.reconnecting = false;
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
      this.retryTimer = undefined;
    }
    this.stopPolling();
    this.client = undefined;
    this.project = undefined;
    this.environments = [];
    this.activeEnvironment = undefined;
    this.features = [];
    this.byName.clear();
    this.tags.clear();
    this.states.clear();
    this.overrideCounts.clear();
    this.liveDetails.clear();
    this.fire();
  }

  refresh(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => (this.refreshing = undefined));
    }
    return this.refreshing;
  }

  private async doRefresh(): Promise<void> {
    if (!this.client || !this.project) {
      return;
    }
    const client = this.client;
    const project = this.project;
    try {
      const [features, tags, envs, events] = await Promise.all([
        client.listFeatures(project.id),
        client.listTags(project.id).catch(() => [] as Tag[]),
        client.listEnvironments(project.id),
        client.listHealthEvents(project.id).catch(() => [] as FeatureHealthEvent[]),
      ]);
      const stateEntries = await Promise.all(
        envs.map(async (e) => {
          const list = await client.listFeatureStates(e.api_key);
          return [e.api_key, new Map(list.map((s) => [s.feature, s]))] as const;
        }),
      );
      const countEntries = await Promise.all(
        envs.map(async (e) => [e.api_key, await client.listOverrideCounts(project.id, e.id).catch(() => new Map())] as const),
      );
      this.features = features.filter((f) => !f.is_archived).sort((a, b) => a.name.localeCompare(b.name));
      this.byName = new Map(this.features.map((f) => [f.name, f]));
      this.tags = new Map(tags.map((t) => [t.id, t]));
      this.environments = envs;
      if (this.activeEnvironment) {
        this.activeEnvironment = envs.find((e) => e.api_key === this.activeEnvironment!.api_key) ?? envs[0];
      }
      this.states = new Map(stateEntries);
      this.overrideCounts = new Map(countEntries);
      await this.loadExperiments(client, envs);
      const latest = new Map<string, FeatureHealthEvent>();
      for (const e of events) {
        const k = `${e.feature}:${e.environment ?? '*'}`;
        const prev = latest.get(k);
        if (!prev || prev.created_at < e.created_at) {
          latest.set(k, e);
        }
      }
      this.health = new Map();
      for (const e of latest.values()) {
        this.health.set(e.feature, [...(this.health.get(e.feature) ?? []), e]);
      }
      this.liveDetails = await this.loadLiveDetails(client, [...latest.values()]);
      this.detectIncidents([...latest.values()]);
      this.lastRefreshed = new Date();
      this.lastError = undefined;
    } catch (err) {
      this.lastError = describe(err);
      this.log.appendLine(`[${new Date().toISOString()}] Refresh failed: ${this.lastError}`);
    }
    this.fire();
  }

  stateFor(feature: Feature, env: Environment | undefined = this.activeEnvironment): FeatureState | undefined {
    return env ? this.states.get(env.api_key)?.get(feature.id) : undefined;
  }

  tagsFor(feature: Feature): Tag[] {
    return (feature.tags ?? []).map((id) => this.tags.get(id)).filter((t): t is Tag => !!t);
  }

  isStale(feature: Feature): boolean {
    return this.tagsFor(feature).some((t) => t.type === 'STALE' || /^stale$/i.test(t.label));
  }

  /** Unhealthy events reported by a Feature Health provider (Grafana, a webhook, ...). */
  unhealthyEvents(feature: Feature): FeatureHealthEvent[] {
    return (this.health.get(feature.id) ?? []).filter((e) => e.type === 'UNHEALTHY');
  }

  isUnhealthy(feature: Feature): boolean {
    return this.unhealthyEvents(feature).length > 0 || this.tagsFor(feature).some((t) => t.type === 'UNHEALTHY');
  }

  /**
   * For flags with an open alert, find exactly who still gets them: the default plus every
   * segment and identity override that is on. Two small requests per alert, none otherwise.
   */
  private async loadLiveDetails(client: FlagsmithClient, latest: FeatureHealthEvent[]): Promise<Map<string, LiveDetail>> {
    const out = new Map<string, LiveDetail>();
    await Promise.all(
      latest
        .filter((e) => e.type === 'UNHEALTHY' && e.environment !== null)
        .map(async (e) => {
          const env = this.environments.find((x) => x.id === e.environment);
          if (!env) {
            return;
          }
          try {
            out.set(`${env.api_key}:${e.feature}`, await this.readLiveDetail(client, env, e.feature));
          } catch (err) {
            this.log.appendLine(`[${new Date().toISOString()}] Could not load overrides for an alert: ${describe(err)}`);
          }
        }),
    );
    return out;
  }

  private async readLiveDetail(client: FlagsmithClient, env: Environment, featureId: number): Promise<LiveDetail> {
    const [states, links] = await Promise.all([
      client.listAllStates(env.id, featureId),
      client.listFeatureSegments(env.id, featureId),
    ]);
    const detail = liveDetailFrom(states, links);
    return { ...detail, segments: detail.segments.map((n) => this.segmentLabel(env, n)) };
  }

  /**
   * Running and paused A/B tests per environment, with their latest results. Skipped quietly when
   * the instance has Experimentation switched off (the API answers 403).
   */
  private async loadExperiments(client: FlagsmithClient, envs: Environment[]): Promise<void> {
    const experiments = new Map<string, Experiment[]>();
    const results = new Map<string, ExperimentResults>();
    await Promise.all(
      envs.map(async (env) => {
        let list: Experiment[];
        try {
          list = (await client.listExperiments(env)).filter((x) => x.status === 'running' || x.status === 'paused');
        } catch {
          return;
        }
        experiments.set(env.api_key, list);
        await Promise.all(
          list.map(async (x) => {
            const r = await client.experimentResults(env, x.id).catch(() => undefined);
            if (r) {
              results.set(`${env.api_key}:${x.id}`, r);
            }
          }),
        );
      }),
    );
    this.experiments = experiments;
    this.experimentResults = results;
  }

  /** The running (or else paused) A/B test on this flag in this environment. */
  experimentFor(feature: Feature, env: Environment): Experiment | undefined {
    const list = (this.experiments.get(env.api_key) ?? []).filter((x) => idOf(x.feature) === feature.id);
    return list.find((x) => x.status === 'running') ?? list[0];
  }

  resultsFor(env: Environment, experiment: Experiment): ExperimentResults | undefined {
    return this.experimentResults.get(`${env.api_key}:${experiment.id}`);
  }

  /** Experiments serve their split through a hidden segment called "experiment-<id>-rollout". */
  segmentLabel(env: Environment, name: string): string {
    const m = /^experiment-(\d+)-rollout$/.exec(name);
    if (!m) {
      return name;
    }
    const exp = (this.experiments.get(env.api_key) ?? []).find((x) => x.id === Number(m[1]));
    return exp ? `A/B test "${exp.name}"` : `A/B test ${m[1]}`;
  }

  /** Asks Flagsmith now who gets the flag in this environment (default and every override). */
  fetchLiveDetail(feature: Feature, env: Environment): Promise<LiveDetail> {
    if (!this.client) {
      return Promise.reject(new Error('Not connected'));
    }
    return this.readLiveDetail(this.client, env, feature.id);
  }

  overridesFor(feature: Feature, env: Environment): OverrideCounts | undefined {
    return this.overrideCounts.get(env.api_key)?.get(feature.id);
  }

  /** Who still gets the flag in this environment, when Flag Responder has looked (open alerts only). */
  liveDetail(feature: Feature, env: Environment): LiveDetail | undefined {
    return this.liveDetails.get(`${env.api_key}:${feature.id}`);
  }

  /** On for anyone in this environment: the default, or any override that is on. */
  isLiveIn(feature: Feature, env: Environment): boolean {
    const detail = this.liveDetail(feature, env);
    return detail ? isLive(detail) : !!this.stateFor(feature, env)?.enabled;
  }

  /** When the flag's default in this environment last changed. */
  changedAt(feature: Feature, env: Environment): string | undefined {
    return this.stateFor(feature, env)?.updated_at;
  }

  /** "4 minutes before the alert", when the flag changed close enough to an alert to matter. */
  changeTiming(feature: Feature, event: FeatureHealthEvent): string | undefined {
    const env = this.environmentById(event.environment);
    return env ? changeVsAlert(this.changedAt(feature, env), event.created_at) : undefined;
  }

  private detectIncidents(latest: FeatureHealthEvent[]): void {
    const recent = Date.now() - 10 * 60 * 1000;
    for (const e of latest) {
      if (this.seenHealth.has(e.id)) {
        continue;
      }
      this.seenHealth.add(e.id);
      const feature = this.features.find((f) => f.id === e.feature);
      // On the first load only surface fresh reports, not old ones.
      if (feature && (this.healthPrimed || Date.parse(e.created_at) > recent)) {
        const incident = { feature, event: e, environment: this.environmentById(e.environment) };
        (e.type === 'UNHEALTHY' ? this.incidentEmitter : this.recoveryEmitter).fire(incident);
      }
    }
    this.healthPrimed = true;
  }

  /** The latest Feature Health report for a flag in one environment (or project-wide). */
  latestHealth(feature: Feature, env: Environment): FeatureHealthEvent | undefined {
    const events = this.health.get(feature.id) ?? [];
    return events.find((e) => e.environment === env.id) ?? events.find((e) => e.environment === null);
  }

  /** What the kill switch turned off for this flag in this environment, kept until it is restored. */
  restorePlan(feature: Feature, env: Environment): RestorePlan | undefined {
    return this.restorePlans()[`${env.api_key}:${feature.id}`];
  }

  hasRestorePlans(): boolean {
    return Object.keys(this.restorePlans()).length > 0;
  }

  private restorePlans(): Record<string, RestorePlan> {
    return this.context.workspaceState.get<Record<string, RestorePlan>>(RESTORE_KEY, {});
  }

  private async saveRestorePlan(feature: Feature, env: Environment, plan: RestorePlan | undefined): Promise<void> {
    const plans = { ...this.restorePlans() };
    const key = `${env.api_key}:${feature.id}`;
    if (plan) {
      plans[key] = plan;
    } else {
      delete plans[key];
    }
    await this.context.workspaceState.update(RESTORE_KEY, plans);
  }

  /** Forgets what the kill switch turned off, when the team decides to keep the flag off. */
  async dropRestorePlan(feature: Feature, env: Environment): Promise<void> {
    await this.saveRestorePlan(feature, env, undefined);
    this.fire();
  }

  /** Turns back on exactly what the kill switch turned off, then forgets the plan. */
  async restoreAfterIncident(feature: Feature, env: Environment): Promise<KillResult> {
    if (!this.client) {
      throw new Error('Not connected');
    }
    const plan = this.restorePlan(feature, env);
    if (!plan) {
      throw new Error(`Nothing to restore for ${feature.name} in ${env.name}`);
    }
    const raw = await this.client.restore(env, feature.id, plan);
    const test = plan.pausedExperiment;
    if (test?.trafficOff) {
      await this.client.setExperimentTraffic(env, await this.client.getExperiment(env, test.id), true);
    }
    if (test?.paused) {
      await this.client.startExperiment(env, test.id);
    }
    await this.saveRestorePlan(feature, env, undefined);
    await this.refresh();
    const testLabel = test?.trafficOff ? [`A/B test "${test.name}"`] : [];
    return {
      ...raw,
      segments: raw.segments + testLabel.length,
      segmentNames: [...raw.segmentNames.map((n) => this.segmentLabel(env, n)), ...testLabel],
      pausedExperiment: test,
    };
  }

  /** Unhealthy flags that are still switched on where the alert fired: the ones that hurt users now. */
  liveIncidents(): Incident[] {
    const out: Incident[] = [];
    for (const feature of this.features) {
      for (const event of this.unhealthyEvents(feature)) {
        const environment = this.environmentById(event.environment);
        if (environment && this.isLiveIn(feature, environment)) {
          out.push({ feature, event, environment });
        }
      }
    }
    return out;
  }

  environmentById(id: number | null): Environment | undefined {
    return id === null ? undefined : this.environments.find((e) => e.id === id);
  }

  environmentName(id: number | null): string {
    return id === null ? 'all environments' : (this.environments.find((e) => e.id === id)?.name ?? `environment ${id}`);
  }

  async toggle(feature: Feature, env: Environment): Promise<boolean> {
    if (!this.client) {
      throw new Error('Not connected');
    }
    const state = this.stateFor(feature, env);
    if (!state) {
      throw new Error(`No state for ${feature.name} in ${env.name}`);
    }
    const next = !state.enabled;
    await this.client.setEnabled(env, state, next);
    await this.refresh();
    return next;
  }

  /** The kill switch: off for the default and every segment and identity override. */
  async turnOffEverywhere(feature: Feature, env: Environment): Promise<KillResult> {
    if (!this.client) {
      throw new Error('Not connected');
    }
    // An A/B test on the flag: pause it, so the broken period stays out of its results, and take
    // its traffic away through the experiment's rollout (its override can't be written directly).
    const experiment = this.experimentFor(feature, env);
    let pausedExperiment: KillResult['pausedExperiment'];
    if (experiment) {
      const full = await this.client.getExperiment(env, experiment.id);
      const paused = full.status === 'running';
      if (paused) {
        await this.client.pauseExperiment(env, full.id);
      }
      const trafficOff = !!full.experiment_rollout?.enabled;
      if (trafficOff) {
        await this.client.setExperimentTraffic(env, full, false);
      }
      if (paused || trafficOff) {
        pausedExperiment = { id: full.id, name: full.name, paused, trafficOff };
      }
    }
    const raw = await this.client.turnOffEverywhere(env, feature.id);
    const testLabel = pausedExperiment?.trafficOff ? [`A/B test "${pausedExperiment.name}"`] : [];
    const result: KillResult = {
      ...raw,
      segments: raw.segments + testLabel.length,
      segmentNames: [...raw.segmentNames.map((n) => this.segmentLabel(env, n)), ...testLabel],
      pausedExperiment,
    };
    if (result.default || result.segments || result.identities || pausedExperiment) {
      await this.saveRestorePlan(feature, env, { ...result, at: new Date().toISOString() });
    }
    await this.refresh();
    return result;
  }

  async createFeature(name: string): Promise<Feature> {
    if (!this.client || !this.project) {
      throw new Error('Not connected');
    }
    const feature = await this.client.createFeature(this.project.id, name);
    await this.refresh();
    return feature;
  }

  featureUrl(feature: Feature, env: Environment | undefined = this.activeEnvironment): string | undefined {
    if (!this.dashboardUrl || !this.project || !env) {
      return undefined;
    }
    return `${this.dashboardUrl}/project/${this.project.id}/environment/${env.api_key}/features?feature=${feature.id}`;
  }

  startPolling(): void {
    this.stopPolling();
    const seconds = vscode.workspace.getConfiguration('flaglens').get<number>('pollSeconds', 15);
    if (seconds <= 0) {
      return;
    }
    const interval = Math.max(5, seconds) * 1000;
    let ticks = 0;
    this.timer = setInterval(() => {
      ticks++;
      // While VS Code is in the background, refresh four times less often to spare the instance.
      if (!vscode.window.state.focused && ticks % 4 !== 0) {
        return;
      }
      void this.refresh();
    }, interval);
    // Coming back to VS Code: catch up at once if the data is older than one interval.
    this.focusSub = vscode.window.onDidChangeWindowState((state) => {
      if (state.focused && this.connected && (!this.lastRefreshed || Date.now() - this.lastRefreshed.getTime() > interval)) {
        void this.refresh();
      }
    });
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.focusSub?.dispose();
    this.focusSub = undefined;
  }

  private focusSub?: vscode.Disposable;

  private async persist(): Promise<void> {
    if (!this.client || !this.project || !this.activeEnvironment) {
      return;
    }
    const value: SavedConnection = {
      apiUrl: this.client.apiUrl,
      projectId: this.project.id,
      environmentKey: this.activeEnvironment.api_key,
    };
    await this.context.globalState.update(CONNECTION_KEY, value);
  }

  private fire(): void {
    void vscode.commands.executeCommand('setContext', 'flaglens.connected', this.connected);
    this.emitter.fire();
  }

  dispose(): void {
    if (this.retryTimer) {
      clearInterval(this.retryTimer);
    }
    this.stopPolling();
    this.emitter.dispose();
    this.incidentEmitter.dispose();
    this.recoveryEmitter.dispose();
  }
}

export interface Incident {
  feature: Feature;
  event: FeatureHealthEvent;
  environment?: Environment;
}

/** One line of human-readable reason from a Feature Health event. */
export function reasonText(e: FeatureHealthEvent): string {
  return (e.reason?.text_blocks ?? []).map((b) => (b.title ? `${b.title}: ${b.text}` : b.text)).join(' · ');
}

export function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) {
      return `${err.message}. Check the API key and that it belongs to this organisation.`;
    }
    return `${err.message}${err.body ? `: ${err.body.slice(0, 200)}` : ''}`;
  }
  if (err instanceof Error) {
    if (err.name === 'TimeoutError' || /aborted due to timeout/i.test(err.message)) {
      return 'Flagsmith did not answer within 15 seconds.';
    }
    if (/fetch failed|ECONNREFUSED/i.test(err.message + String((err as { cause?: unknown }).cause ?? ''))) {
      return 'Could not reach the Flagsmith API. Is the instance running?';
    }
    return err.message;
  }
  return String(err);
}
