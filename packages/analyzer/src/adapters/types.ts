export interface AdapterContext {
  pageUrl: string;
  pageHtml: string;
  pageTitle: string;
}

/**
 * Optional, site specific hints. The generic resource graph works without an
 * adapter; an adapter may only improve container detection and naming.
 */
export interface AnalyzerAdapter {
  name: string;
  matches(context: AdapterContext): boolean;
  /** Extra score for a candidate iframe URL. */
  boostIframe?(url: string): number;
  /** Clean up the game display name. */
  extractName?(context: AdapterContext): string | null;
  /** Notes shown in the analysis warning list. */
  warnings?(context: AdapterContext): string[];
}
