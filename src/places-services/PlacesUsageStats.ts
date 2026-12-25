import { isRecord } from 'places-shared/utils';

export interface IDailyStats {
  totalCalls: number;

  successfulCalls: number;

  failedCalls: number;

  cacheHits: number;

  totalTime: number;
}

export interface IOriginStats {
  calls: number;

  cacheHits: number;

  failedCalls: number;

  lastCall: number;
}

export interface IServiceOrigins {
  notes: Record<string, IOriginStats>;

  blocks: Record<string, IOriginStats>;
}

export interface IPlacesUsageStats extends IDailyStats {
  firstCall?: number;

  lastCall?: number;

  dailyHistory: Record<string, IDailyStats>;
}

export function emptyDailyStats(): IDailyStats {
  return { totalCalls: 0, successfulCalls: 0, failedCalls: 0, cacheHits: 0, totalTime: 0 };
}

export function emptyOriginStats(): IOriginStats {
  return { calls: 0, cacheHits: 0, failedCalls: 0, lastCall: 0 };
}

export function emptyUsageStats(): IPlacesUsageStats {
  return { totalCalls: 0, successfulCalls: 0, failedCalls: 0, cacheHits: 0, totalTime: 0, dailyHistory: {} };
}

function readNumber(source: Record<string, unknown>, key: string): number {
  const value = source[key];

  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function normalizeDailyStats(source: unknown): IDailyStats {
  if (!isRecord(source)) return emptyDailyStats();

  return {
    totalCalls: readNumber(source, 'totalCalls'),
    successfulCalls: readNumber(source, 'successfulCalls'),
    failedCalls: readNumber(source, 'failedCalls'),
    cacheHits: readNumber(source, 'cacheHits'),
    totalTime: readNumber(source, 'totalTime'),
  };
}

export function normalizeUsageStats(source: unknown): IPlacesUsageStats {
  if (!isRecord(source)) return emptyUsageStats();

  const dailyHistory: Record<string, IDailyStats> = {};
  const storedHistory = source.dailyHistory;

  if (isRecord(storedHistory)) {
    for (const [date, dayStats] of Object.entries(storedHistory)) {
      dailyHistory[date] = normalizeDailyStats(dayStats);
    }
  }

  const firstCall = readNumber(source, 'firstCall');
  const lastCall = readNumber(source, 'lastCall');

  return {
    ...normalizeDailyStats(source),
    ...(firstCall > 0 ? { firstCall } : {}),
    ...(lastCall > 0 ? { lastCall } : {}),
    dailyHistory,
  };
}

export function normalizeServiceOrigins(source: unknown): IServiceOrigins {
  const result: IServiceOrigins = { notes: {}, blocks: {} };

  if (!isRecord(source)) return result;

  for (const dimension of ['notes', 'blocks'] as const) {
    const stored = source[dimension];

    if (!isRecord(stored)) continue;

    for (const [key, entry] of Object.entries(stored)) {
      if (!isRecord(entry)) continue;

      result[dimension][key] = {
        calls: readNumber(entry, 'calls'),
        cacheHits: readNumber(entry, 'cacheHits'),
        failedCalls: readNumber(entry, 'failedCalls'),
        lastCall: readNumber(entry, 'lastCall'),
      };
    }
  }

  return result;
}
