// Puts a flag's last change next to the alert it may have caused.
// "Was this flag changed just before things broke?" is the first question in a flag incident.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "less than a minute", "4 minutes", "1 hour", "3 days". */
export function duration(ms: number): string {
  const abs = Math.abs(ms);
  for (const [size, unit] of [
    [DAY, 'day'],
    [HOUR, 'hour'],
    [MINUTE, 'minute'],
  ] as const) {
    if (abs >= size) {
      const n = Math.floor(abs / size);
      return `${n} ${unit}${n === 1 ? '' : 's'}`;
    }
  }
  return 'less than a minute';
}

/**
 * How a flag's last change in an environment relates to an alert there:
 * "4 minutes before the alert" or "2 minutes after the alert".
 * Undefined when a time is missing, or when the change is over 7 days older than the alert
 * and the link is too weak to point at.
 */
export function changeVsAlert(changedAt: string | undefined, alertAt: string | undefined): string | undefined {
  if (!changedAt || !alertAt) {
    return undefined;
  }
  const diff = Date.parse(alertAt) - Date.parse(changedAt);
  if (!Number.isFinite(diff) || diff > 7 * DAY) {
    return undefined;
  }
  return `${duration(diff)} ${diff >= 0 ? 'before' : 'after'} the alert`;
}
