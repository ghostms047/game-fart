import { isRecord, ValidationError, type ValidationIssue } from './validation.js';
import type { AnalysisResult, DownloadProgress } from './types.js';

export const PROTOCOL_VERSION = 1;

export type CommandType =
  | 'AUTH'
  | 'PING'
  | 'ANALYZE'
  | 'START_DOWNLOAD'
  | 'CANCEL_DOWNLOAD'
  | 'IMPORT_PACKAGE'
  | 'OPEN_GAME'
  | 'SAVE_GAME'
  | 'LOAD_GAME'
  | 'GET_LIBRARY';

export const COMMAND_TYPES: readonly CommandType[] = [
  'AUTH',
  'PING',
  'ANALYZE',
  'START_DOWNLOAD',
  'CANCEL_DOWNLOAD',
  'IMPORT_PACKAGE',
  'OPEN_GAME',
  'SAVE_GAME',
  'LOAD_GAME',
  'GET_LIBRARY',
];

export interface ProtocolRequest {
  v: 1;
  id: string;
  type: CommandType;
  payload: Record<string, unknown>;
}

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNKNOWN_COMMAND'
  | 'NOT_FOUND'
  | 'PACKAGE_INVALID'
  | 'IO_ERROR'
  | 'CANCELLED'
  | 'UNAVAILABLE'
  | 'INTERNAL';

export interface ProtocolResponse {
  v: 1;
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: ErrorCode; message: string; details?: unknown };
}

export type ProtocolEventType = 'DOWNLOAD_PROGRESS' | 'PACKAGE_CREATED' | 'GAME_STATE';

export interface ProtocolEvent {
  v: 1;
  type: 'event';
  event: ProtocolEventType;
  payload: unknown;
}

const MAX_ID_LENGTH = 128;

export function parseRequest(raw: unknown): ProtocolRequest {
  const issues: ValidationIssue[] = [];
  if (!isRecord(raw)) {
    throw new ValidationError('Message is not a JSON object.', [{ field: '$', message: 'expected object' }]);
  }
  if (raw['v'] !== PROTOCOL_VERSION) {
    issues.push({ field: 'v', message: `expected ${PROTOCOL_VERSION}` });
  }
  const id = raw['id'];
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_LENGTH) {
    issues.push({ field: 'id', message: 'expected a short string' });
  }
  const type = raw['type'];
  if (typeof type !== 'string' || !(COMMAND_TYPES as readonly string[]).includes(type)) {
    issues.push({ field: 'type', message: 'unknown command' });
  }
  const payload = raw['payload'] ?? {};
  if (!isRecord(payload)) {
    issues.push({ field: 'payload', message: 'expected object' });
  }
  if (issues.length > 0) {
    throw new ValidationError('Malformed native messaging request.', issues);
  }
  return {
    v: PROTOCOL_VERSION,
    id: id as string,
    type: type as CommandType,
    payload: payload as Record<string, unknown>,
  };
}

export function isProtocolResponse(value: unknown): value is ProtocolResponse {
  return isRecord(value) && value['v'] === PROTOCOL_VERSION && typeof value['ok'] === 'boolean';
}

export function okResponse(id: string, result: unknown): ProtocolResponse {
  return { v: PROTOCOL_VERSION, id, ok: true, result };
}

export function errorResponse(id: string, code: ErrorCode, message: string, details?: unknown): ProtocolResponse {
  return { v: PROTOCOL_VERSION, id, ok: false, error: { code, message, details } };
}

/** Structural validation for an analysis produced by the extension. */
export function parseAnalysis(raw: unknown): AnalysisResult {
  if (!isRecord(raw)) throw new ValidationError('Analysis payload is not an object.');
  const required = ['gameId', 'name', 'pageUrl', 'entryPoint', 'baseUrl', 'resources', 'summary'] as const;
  for (const key of required) {
    if (!(key in raw)) throw new ValidationError(`Analysis is missing "${key}".`);
  }
  if (!Array.isArray(raw['resources'])) throw new ValidationError('Analysis resources must be a list.');
  if (raw['resources'].length > 100000) throw new ValidationError('Too many resources in analysis.');
  const resources = raw['resources'].map((item, index) => {
    if (!isRecord(item) || typeof item['url'] !== 'string' || typeof item['path'] !== 'string') {
      throw new ValidationError(`Resource ${index} is malformed.`);
    }
    return item as unknown as AnalysisResult['resources'][number];
  });
  const summary = raw['summary'];
  if (!isRecord(summary)) throw new ValidationError('Analysis summary is malformed.');
  return { ...(raw as unknown as AnalysisResult), resources };
}

export function parseProgress(raw: unknown): DownloadProgress {
  if (!isRecord(raw) || typeof raw['jobId'] !== 'string') {
    throw new ValidationError('Progress payload is malformed.');
  }
  return raw as unknown as DownloadProgress;
}
