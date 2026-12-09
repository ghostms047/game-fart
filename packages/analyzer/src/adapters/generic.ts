import type { AnalyzerAdapter } from './types.js';

/** The default, site agnostic adapter. It adds no special rules. */
export const genericAdapter: AnalyzerAdapter = {
  name: 'generic',
  matches: () => true,
  extractName: (context) => context.pageTitle || null,
};
