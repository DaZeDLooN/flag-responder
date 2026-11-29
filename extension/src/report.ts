// Pure comparison of "flags the code reads" against "flags Flagsmith has". Shared by the CLI and tests.
import { Environment, Feature, FeatureHealthEvent, FeatureState, Tag } from './api';
import { closestKey } from './scanner';

export interface Location {
  file: string;
  line: number;
  strong: boolean;
}

export interface Finding {
  kind: 'missing' | 'stale' | 'unhealthy' | 'unreferenced';
  key: string;
  message: string;
  locations: Location[];
}

export interface ProjectData {
  features: Feature[];
  tags: Tag[];
  environments: Environment[];
  /** environment api_key -> feature id -> state */
  states: Map<string, Map<number, FeatureState>>;
  health: FeatureHealthEvent[];
}

export function buildReport(usages: Map<string, Location[]>, data: ProjectData): Finding[] {
  const byName = new Map(data.features.filter((f) => !f.is_archived).map((f) => [f.name, f]));
  const tagById = new Map(data.tags.map((t) => [t.id, t]));
  const findings: Finding[] = [];

  const latest = new Map<string, FeatureHealthEvent>();
  for (const e of data.health) {
    const k = `${e.feature}:${e.environment ?? '*'}`;
    const prev = latest.get(k);
    if (!prev || prev.created_at < e.created_at) {
      latest.set(k, e);
    }
  }

  for (const [key, locations] of [...usages.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const feature = byName.get(key);
    if (!feature) {
      if (locations.some((l) => l.strong)) {
        const guess = closestKey(key, byName.keys());
        findings.push({
          kind: 'missing',
          key,
          message: `"${key}" is not a flag in this Flagsmith project; the SDK silently falls back to its default.${guess ? ` Did you mean "${guess}"?` : ''}`,
          locations,
        });
      }
      continue;
    }
    const tags = (feature.tags ?? []).map((id) => tagById.get(id)).filter((t): t is Tag => !!t);
    if (tags.some((t) => t.type === 'STALE' || /^stale$/i.test(t.label))) {
      findings.push({ kind: 'stale', key, message: `"${key}" is tagged stale in Flagsmith but still checked in code.`, locations });
    }
    for (const e of latest.values()) {
      if (e.feature !== feature.id || e.type !== 'UNHEALTHY') {
        continue;
      }
      const env = data.environments.find((x) => x.id === e.environment);
      const on = env ? !!data.states.get(env.api_key)?.get(feature.id)?.enabled : false;
      const why = (e.reason?.text_blocks ?? []).map((b) => (b.title ? `${b.title}: ${b.text}` : b.text)).join(' · ');
      findings.push({
        kind: 'unhealthy',
        key,
        message: `"${key}" is unhealthy in ${env?.name ?? 'all environments'}${on ? ' and still on' : ''}${why ? `: ${why}` : ''}.`,
        locations,
      });
    }
  }

  for (const feature of byName.values()) {
    if (!usages.has(feature.name)) {
      findings.push({ kind: 'unreferenced', key: feature.name, message: `"${feature.name}" exists in Flagsmith but nothing in this code reads it.`, locations: [] });
    }
  }
  return findings;
}
