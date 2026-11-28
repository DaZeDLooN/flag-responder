// Minimal declarations for the Flagsmith SDKs this demo uses, so it type-checks without
// installing packages. In a real app, `npm install flagsmith flagsmith-nodejs` provides these.

declare module 'flagsmith-nodejs' {
  export interface Flags {
    isFeatureEnabled(name: string): boolean;
    getFeatureValue(name: string): unknown;
  }
  export default class Flagsmith {
    constructor(options: { environmentKey: string; apiUrl?: string });
    getIdentityFlags(identifier: string): Promise<Flags>;
  }
}

declare module 'flagsmith' {
  const flagsmith: {
    hasFeature(name: string): boolean;
    getValue(name: string): unknown;
  };
  export default flagsmith;
}

declare module 'flagsmith/react' {
  export function useFlags<K extends string>(keys: K[]): Record<K, { enabled: boolean; value: unknown }>;
}

declare const process: { env: Record<string, string | undefined> };

declare namespace JSX {
  type Element = unknown;
  interface IntrinsicElements {
    [name: string]: { className?: string; children?: unknown };
  }
}
