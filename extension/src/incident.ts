// Builds the incident summary Flag Responder copies to the clipboard, ready to paste into
// Slack, an incident channel or a GitHub issue. Pure functions, so they are unit tested.
import { FeatureSegment, FeatureState, idOf } from './api';

/** Who still gets a flag in one environment: the default and any overrides that are on. */
export interface LiveDetail {
  default: boolean;
  segments: string[];
  identities: number;
}

/** Reads every state of one flag in one environment (default and overrides) into a LiveDetail. */
export function liveDetailFrom(states: FeatureState[], links: FeatureSegment[]): LiveDetail {
  const names = new Map(links.map((l) => [l.id, l.segment_name ?? `segment ${l.segment}`]));
  const on = states.filter((s) => s.enabled);
  const isIdentity = (s: FeatureState) => idOf(s.identity) !== undefined;
  const isSegment = (s: FeatureState) => !isIdentity(s) && idOf(s.feature_segment) !== undefined;
  return {
    default: on.some((s) => !isIdentity(s) && !isSegment(s)),
    segments: on.filter(isSegment).map((s) => names.get(idOf(s.feature_segment)!) ?? 'a segment'),
    identities: on.filter(isIdentity).length,
  };
}

export interface IncidentFacts {
  flag: string;
  environment: string;
  provider?: string | null;
  reason?: string;
  alertAt?: string;
  alertLinks: { title: string; url: string }[];
  live?: LiveDetail;
  changeTiming?: string;
  /** e.g. 'A/B test "One-page checkout" (paused; one_page +48%, 93% chance to win before the incident)' */
  experiment?: string;
  references: { path: string; line: number; url?: string }[];
  dashboardUrl?: string;
}

export function isLive(live: LiveDetail | undefined): boolean {
  return !!live && (live.default || live.segments.length > 0 || live.identities > 0);
}

/** "the default, segment beta_testers and 2 identity overrides". */
/** "the default and segment internal_staff": what a kill switch turned off, from its record. */
export function planText(plan: { default: boolean; segmentNames: string[]; identities: number }): string {
  return describeLive({ default: plan.default, segments: plan.segmentNames, identities: plan.identities });
}

export function describeLive(live: LiveDetail): string {
  const parts: string[] = [];
  if (live.default) {
    parts.push('the default');
  }
  for (const s of live.segments) {
    parts.push(s.startsWith('A/B test') ? s : `segment ${s}`);
  }
  if (live.identities) {
    parts.push(`${live.identities} identity override${live.identities === 1 ? '' : 's'}`);
  }
  if (!parts.length) {
    return 'nothing';
  }
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function utc(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : `${d.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function incidentSummary(f: IncidentFacts): string {
  const lines = [`**Flag incident: \`${f.flag}\` in ${f.environment}**`, ''];
  const from = f.provider ? ` from ${f.provider}` : '';
  const when = f.alertAt ? ` at ${utc(f.alertAt)}` : '';
  lines.push(`- Alert${from}${when}: ${f.reason || 'no reason given'}`);
  for (const l of f.alertLinks) {
    lines.push(`- ${l.title}: ${l.url}`);
  }
  if (f.live) {
    lines.push(
      isLive(f.live)
        ? `- Still on in ${f.environment} for ${describeLive(f.live)}`
        : `- Off for everyone in ${f.environment} now`,
    );
  }
  if (f.changeTiming) {
    lines.push(`- Flag last changed in ${f.environment} ${f.changeTiming}`);
  }
  if (f.experiment) {
    lines.push(`- ${f.experiment}`);
  }
  if (f.references.length) {
    lines.push('- Checked in code at:');
    for (const r of f.references) {
      const label = `${r.path}:${r.line}`;
      lines.push(r.url ? `  - [${label}](${r.url})` : `  - ${label}`);
    }
  } else {
    lines.push('- Not referenced in this workspace');
  }
  if (f.dashboardUrl) {
    lines.push(`- Flagsmith: ${f.dashboardUrl}`);
  }
  return lines.join('\n');
}
