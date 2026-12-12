import { config } from "../config/env.js";

export type RequestStatus = "success" | "empty" | "blocked" | "error" | "cached";

export interface TokenUsage {
  prompt: number;
  output: number;
  thoughts: number;
  toolUse: number;
  total: number;
}

export interface Source {
  title: string;
  uri: string;
  domain?: string;
}

export interface RequestRecord {
  id: string;
  time: string; // ISO timestamp
  query: string;
  siteFilter?: string;
  timeRange?: string;
  status: RequestStatus;
  durationMs: number;
  retries: number;
  tokens?: TokenUsage;
  searchQueries?: string[];
  sources?: Source[];
  costUsd?: number;
  error?: string;
  answerPreview?: string;
}

const startedAt = Date.now();
const recent: RequestRecord[] = [];

/** Rough cost estimate from token counts. Prices are per 1M tokens / per grounded request, set via env. */
export function estimateCost(tokens: TokenUsage | undefined, grounded: boolean): number {
  if (!tokens) return 0;
  const input = (tokens.prompt + tokens.toolUse) / 1e6 * config.priceInputPerM;
  // Thinking tokens are billed at the output rate
  const output = (tokens.output + tokens.thoughts) / 1e6 * config.priceOutputPerM;
  const search = grounded ? config.priceSearchPerRequest : 0;
  return input + output + search;
}

export function recordRequest(rec: RequestRecord) {
  recent.unshift(rec);
  if (recent.length > config.statsHistorySize) recent.length = config.statsHistorySize;
}

export function getRecent(): RequestRecord[] {
  return recent;
}

function percentile(sorted: number[], p: number) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** Aggregate stats over the in-memory history (since start or since local midnight). */
export function getSummary() {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const summarize = (list: RequestRecord[]) => {
    const live = list.filter((r) => r.status !== "cached");
    const durations = live.map((r) => r.durationMs).sort((a, b) => a - b);
    return {
      requests: list.length,
      cacheHits: list.length - live.length,
      errors: list.filter((r) => r.status === "error" || r.status === "blocked").length,
      retries: list.reduce((n, r) => n + r.retries, 0),
      avgMs: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : 0,
      p95Ms: percentile(durations, 0.95),
      tokens: live.reduce((n, r) => n + (r.tokens?.total ?? 0), 0),
      costUsd: live.reduce((n, r) => n + (r.costUsd ?? 0), 0),
    };
  };
  return {
    uptimeSec: Math.round((Date.now() - startedAt) / 1000),
    today: summarize(recent.filter((r) => new Date(r.time) >= midnight)),
    all: summarize(recent),
    historySize: config.statsHistorySize,
  };
}

// ---------------------------------------------------------------------------
// Short-lived response cache (agents frequently repeat identical searches)
// ---------------------------------------------------------------------------

interface CacheEntry<T> {
  value: T;
  expires: number;
}

const cache = new Map<string, CacheEntry<unknown>>();
const MAX_CACHE_ENTRIES = 500;

export function cacheKey(query: string, site?: string, range?: string) {
  return JSON.stringify([query.trim().toLowerCase(), site?.trim().toLowerCase() ?? "", range?.trim().toLowerCase() ?? ""]);
}

export function cacheGet<T>(key: string): T | undefined {
  if (config.cacheTtlMs <= 0) return undefined;
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expires < Date.now()) {
    cache.delete(key);
    return undefined;
  }
  return entry.value as T;
}

export function cacheSet<T>(key: string, value: T) {
  if (config.cacheTtlMs <= 0) return;
  if (cache.size >= MAX_CACHE_ENTRIES) {
    // Map preserves insertion order: drop the oldest entry
    cache.delete(cache.keys().next().value!);
  }
  cache.set(key, { value, expires: Date.now() + config.cacheTtlMs });
}

export function cacheSize() {
  return cache.size;
}

export function cacheClear() {
  cache.clear();
}
