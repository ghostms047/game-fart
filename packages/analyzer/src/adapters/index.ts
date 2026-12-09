import { genericAdapter } from './generic.js';
import { gameJoltAdapter, itchAdapter } from './itch.js';
import type { AnalyzerAdapter } from './types.js';

export * from './types.js';
export { genericAdapter, itchAdapter, gameJoltAdapter };

const adapters: AnalyzerAdapter[] = [itchAdapter, gameJoltAdapter];

/** Add an adapter at runtime (used by future site modules and tests). */
export function registerAdapter(adapter: AnalyzerAdapter): void {
  adapters.unshift(adapter);
}

export function selectAdapter(context: Parameters<AnalyzerAdapter['matches']>[0]): AnalyzerAdapter {
  for (const adapter of adapters) {
    try {
      if (adapter.matches(context)) return adapter;
    } catch {
      // A broken adapter must never break the analysis.
    }
  }
  return genericAdapter;
}
