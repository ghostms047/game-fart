import type {
  DownloadPlan,
  DownloadPlanEntry,
  ExternalService,
  OfflineAssessment,
  ResourceNode,
} from '@game-fart/shared';
import { classifyUrl } from './domains.js';

export interface DownloadPlanInput {
  gameName: string;
  resources: readonly ResourceNode[];
  externalServices: readonly ExternalService[];
  offline: OfflineAssessment;
}

/**
 * The download plan is the contract shown to the user before packaging: what
 * was found, what can be fetched, what cannot, and why.
 */
export function buildDownloadPlan(input: DownloadPlanInput): DownloadPlan {
  const entries: DownloadPlanEntry[] = input.resources.map((resource) => {
    const domain = resource.domain ?? classifyUrl(resource.url).class;
    return {
      url: resource.url,
      path: resource.path,
      kind: resource.kind,
      size: resource.size,
      downloadable: resource.downloadable,
      domain,
      ...(resource.reason ? { reason: resource.reason } : {}),
    };
  });
  return {
    gameName: input.gameName,
    discovered: input.resources.length,
    downloadable: input.resources.filter((resource) => resource.downloadable).length,
    externalServices: input.externalServices.length,
    unavailable: input.resources.filter((resource) => !resource.downloadable).length,
    estimatedBytes: input.resources.reduce((sum, resource) => sum + (resource.size ?? 0), 0),
    offlineStatus: input.offline.status,
    entries,
  };
}
