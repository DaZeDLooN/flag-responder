// Finds Flagsmith flag keys in source code without any network access.
// Works for the JS/TS, React, Node, Python, Go, Java/Kotlin, .NET, Ruby and PHP SDK call shapes.

export interface FlagReference {
  key: string;
  /** Offset of the first character of the key (inside the quotes). */
  start: number;
  end: number;
  /**
   * Strong references come from calls that only ever take a flag key,
   * so an unknown key there is almost certainly a bug.
   */
  strong: boolean;
}

const KEY = `([A-Za-z0-9_.:\\-]+)`;
const Q = `['"\`]`;

const STRONG_CALLS = [
  'hasFeature',
  'isFeatureEnabled',
  'is_feature_enabled',
  'IsFeatureEnabled',
  'getFeatureValue',
  'get_feature_value',
  'GetFeatureValue',
  'getFlag',
  'get_flag',
  'GetFlag',
  'feature_enabled\\?',
  'featureEnabled',
];

const BUILT_IN: { re: RegExp; strong: boolean }[] = [
  { re: new RegExp(`\\b(?:${STRONG_CALLS.join('|')})\\s*\\(\\s*${Q}${KEY}${Q}`, 'g'), strong: true },
  // flagsmith.getValue('x') — only when called on something named flagsmith, to avoid Map.getValue noise.
  { re: new RegExp(`\\bflagsmith\\??\\.getValue\\s*\\(\\s*${Q}${KEY}${Q}`, 'g'), strong: true },
  // flags.getValue('x') / flags.get_value('x') style, weaker signal.
  { re: new RegExp(`\\bflags\\??\\.(?:getValue|get_value|GetValue)\\s*\\(\\s*${Q}${KEY}${Q}`, 'g'), strong: false },
];

const ARRAY_CALL = /\buseFlags\s*\(\s*\[([^\]]*)\]/g;
const STRING_IN_ARRAY = /['"`]([A-Za-z0-9_.:\-]+)['"`]/g;

export function compileExtraPatterns(patterns: string[]): RegExp[] {
  const out: RegExp[] = [];
  for (const p of patterns) {
    try {
      out.push(new RegExp(p, 'g'));
    } catch {
      // Ignore invalid user patterns; they are reported once in the output channel by the caller.
    }
  }
  return out;
}

export function scanText(text: string, extra: RegExp[] = []): FlagReference[] {
  const refs: FlagReference[] = [];
  const seen = new Set<number>();

  const push = (key: string, start: number, strong: boolean) => {
    if (seen.has(start)) {
      return;
    }
    seen.add(start);
    // A call left in a comment still counts as a reference, but is never reported as a bug.
    refs.push({ key, start, end: start + key.length, strong: strong && !inComment(text, start) });
  };

  for (const { re, strong } of BUILT_IN) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const key = m[1];
      const start = m.index + m[0].lastIndexOf(key);
      push(key, start, strong);
    }
  }

  ARRAY_CALL.lastIndex = 0;
  let a: RegExpExecArray | null;
  while ((a = ARRAY_CALL.exec(text))) {
    const inner = a[1];
    const innerStart = a.index + a[0].indexOf(inner);
    STRING_IN_ARRAY.lastIndex = 0;
    let s: RegExpExecArray | null;
    while ((s = STRING_IN_ARRAY.exec(inner))) {
      push(s[1], innerStart + s.index + 1, true);
    }
  }

  for (const re of extra) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      if (!m[1]) {
        continue;
      }
      const start = m.index + m[0].lastIndexOf(m[1]);
      push(m[1], start, true);
    }
  }

  return refs.sort((x, y) => x.start - y.start);
}

const STRINGS = /(['"`])(?:\\.|(?!\1)[^\\\n])*\1/g;

/**
 * True when `pos` is inside a // or # line comment, or a /* block comment *\/. A quick check
 * rather than a parser: strings on the line are blanked first, so "src/**\/*.ts" or "#fff" in a
 * string do not count as comments.
 */
export function inComment(text: string, pos: number): boolean {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  const before = text.slice(lineStart, pos).replace(STRINGS, '""');
  if (/\/\/|(^|\s)#/.test(before)) {
    return true;
  }
  const open = text.lastIndexOf('/*', pos);
  if (open === -1 || text.lastIndexOf('*/', pos) > open) {
    return false;
  }
  const openLineStart = text.lastIndexOf('\n', open - 1) + 1;
  const openLineEnd = text.indexOf('\n', open);
  const openLine = text.slice(openLineStart, openLineEnd === -1 ? undefined : openLineEnd);
  return openLine.replace(STRINGS, '""').includes('/*');
}

/** Classic Levenshtein distance, used for "did you mean" suggestions. */
export function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

export function closestKey(key: string, candidates: Iterable<string>): string | undefined {
  let best: string | undefined;
  let bestScore = Infinity;
  for (const c of candidates) {
    const d = editDistance(key.toLowerCase(), c.toLowerCase());
    if (d < bestScore) {
      bestScore = d;
      best = c;
    }
  }
  const limit = Math.max(2, Math.floor(key.length / 3));
  return bestScore <= limit ? best : undefined;
}
