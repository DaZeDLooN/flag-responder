import * as vscode from 'vscode';
import {
  ApiError,
  Environment,
  Feature,
  FeatureHealthEvent,
  FeatureState,
  FlagsmithClient,
  Project,
  Tag,
  dashboardBase,
} from './api';

export interface SavedConnection {
  apiUrl: string;
  projectId: number;
  environmentKey: string;
}

const CONNECTION_KEY = 'flaglens.connection';
const secretKeyFor = (apiUrl: string) => `flaglens.apiKey:${apiUrl}`;

/** Holds everything FlagLens knows about the connected Flagsmith project. */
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
  lastRefreshed?: Date;
  lastError?: string;

  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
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

  /** Restores the last connection on startup, silently. */
  async restore(): Promise<void> {
    const saved = this.saved();
    if (!saved) {
      return;
    }
    const key = await this.readKey(saved.apiUrl);
    if (!key) {
      return;
    }
    try {
      await this.connect(new FlagsmithClient(saved.apiUrl, key), saved.projectId, saved.environmentKey);
    } catch (err) {
      this.lastError = describe(err);
      this.log.appendLine(`Could not restore connection: ${this.lastError}`);
      this.fire();
    }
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
    this.stopPolling();
    this.client = undefined;
    this.project = undefined;
    this.environments = [];
    this.activeEnvironment = undefined;
    this.features = [];
    this.byName.clear();
    this.tags.clear();
    this.states.clear();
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
      this.features = features.filter((f) => !f.is_archived).sort((a, b) => a.name.localeCompare(b.name));
      this.byName = new Map(this.features.map((f) => [f.name, f]));
      this.tags = new Map(tags.map((t) => [t.id, t]));
      this.environments = envs;
      if (this.activeEnvironment) {
        this.activeEnvironment = envs.find((e) => e.api_key === this.activeEnvironment!.api_key) ?? envs[0];
      }
      this.states = new Map(stateEntries);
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
    if (seconds > 0) {
      this.timer = setInterval(() => void this.refresh(), Math.max(5, seconds) * 1000);
    }
  }

  stopPolling(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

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
    this.stopPolling();
    this.emitter.dispose();
  }
}

export function describe(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401 || err.status === 403) {
      return `${err.message}. Check the API key and that it belongs to this organisation.`;
    }
    return `${err.message}${err.body ? `: ${err.body.slice(0, 200)}` : ''}`;
  }
  if (err instanceof Error) {
    if (/fetch failed|ECONNREFUSED/i.test(err.message + String((err as { cause?: unknown }).cause ?? ''))) {
      return 'Could not reach the Flagsmith API. Is the instance running?';
    }
    return err.message;
  }
  return String(err);
}
