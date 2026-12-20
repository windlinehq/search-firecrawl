import type { ConfigRecord, PluginContext } from "@windline/sdk";
import { provider } from "./provider";

export interface Config {
  mode: string;
  includeDomains: string[];
  excludeDomains: string[];
  crawlEnabled: boolean;
  defaultCrawlPages: number;
  maxCrawlPages: number;
  numResults: number;
  maxCharacters: number;
  timeoutMs: number;
  extendedTimeoutMs: number;
}

export const defaults: Config = {
  mode: provider.defaultMode,
  includeDomains: [],
  excludeDomains: [],
  crawlEnabled: true,
  defaultCrawlPages: 5,
  maxCrawlPages: 10,
  numResults: 8,
  maxCharacters: 2000,
  timeoutMs: 30000,
  extendedTimeoutMs: 120000,
};

const bounds = {
  defaultCrawlPages: [1, 10],
  maxCrawlPages: [1, 10],
  numResults: [1, provider.maxResults],
  maxCharacters: [100, 50000],
  timeoutMs: [1000, 300000],
  extendedTimeoutMs: [1000, 300000],
} as const;

const DOMAIN_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const BASE_URL_RE = /^https?:\/\/[^\s]+$/;
const ENV_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const TRAILING_SLASH = /\/+$/;

function validDomains(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 100) return false;
  return value.every((host) =>
    typeof host === "string" &&
    host.length <= 255 &&
    host.split(".").every((part) => DOMAIN_LABEL.test(part)),
  ) && new Set(value.map((host) => host.toLowerCase())).size === value.length;
}

function validBaseUrl(value: unknown): value is string {
  if (typeof value !== "string" || !BASE_URL_RE.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const secretReference = /^secret:([^:\s]+)(?::([^:\s]+))?$/;

type ParsedSecretRef = { id: string; provider?: string };
type CachedConfig = {
  config: Config;
  baseUrl?: string;
  baseUrlInvalid?: boolean;
  secretRef?: ParsedSecretRef | null;
};
const configCache = new WeakMap<ConfigRecord, CachedConfig>();

/** Validate semantic constraints that are more specific than the manifest schema. */
export function validateConfig(values: ConfigRecord): void {
  if (values.mode !== undefined &&
      (typeof values.mode !== "string" || !provider.modes.includes(values.mode))) {
    throw new Error("Choose a supported Firecrawl search mode.");
  }

  for (const field of ["includeDomains", "excludeDomains"] as const) {
    if (values[field] !== undefined && !validDomains(values[field])) {
      throw new Error("Use up to 100 unique hostnames without URLs or paths.");
    }
  }

  for (const [field, [min, max]] of Object.entries(bounds)) {
    const value = values[field];
    if (value !== undefined &&
        (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max)) {
      throw new Error(`Enter ${field} as an integer from ${min} to ${max}.`);
    }
  }

  if (values.crawlEnabled !== undefined && typeof values.crawlEnabled !== "boolean") {
    throw new Error("Choose on or off for web crawling.");
  }
  if (values.baseUrl !== undefined && !validBaseUrl(values.baseUrl)) {
    throw new Error("Use an HTTP(S) Firecrawl API URL without credentials, query, or fragment.");
  }
  if (values.apiKeyEnv !== undefined &&
      (typeof values.apiKeyEnv !== "string" || !ENV_NAME_RE.test(values.apiKeyEnv))) {
    throw new Error("Use a valid environment variable name for the Firecrawl key.");
  }
  if (values.apiKeySecret !== undefined &&
      (typeof values.apiKeySecret !== "string" || !secretReference.test(values.apiKeySecret))) {
    throw new Error("apiKeySecret must be a secret@1 reference, not a raw key.");
  }
}

function stringValue(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function numberValue(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function domainList(value: unknown): string[] {
  return Array.isArray(value) && value.every((domain) => typeof domain === "string")
    ? [...value]
    : [];
}

function getCached(values: ConfigRecord): CachedConfig {
  let cached = configCache.get(values);
  if (cached) return cached;
  const maxCrawlPages = numberValue(values.maxCrawlPages, defaults.maxCrawlPages);
  cached = {
    config: {
      mode: stringValue(values.mode, defaults.mode),
      includeDomains: domainList(values.includeDomains),
      excludeDomains: domainList(values.excludeDomains),
      crawlEnabled: typeof values.crawlEnabled === "boolean" ? values.crawlEnabled : defaults.crawlEnabled,
      defaultCrawlPages: Math.min(numberValue(values.defaultCrawlPages, defaults.defaultCrawlPages), maxCrawlPages),
      maxCrawlPages,
      numResults: numberValue(values.numResults, defaults.numResults),
      maxCharacters: numberValue(values.maxCharacters, defaults.maxCharacters),
      timeoutMs: numberValue(values.timeoutMs, defaults.timeoutMs),
      extendedTimeoutMs: numberValue(values.extendedTimeoutMs, defaults.extendedTimeoutMs),
    },
  };
  configCache.set(values, cached);
  return cached;
}

/** Use explicit fallbacks because Core does not insert JSON Schema defaults. */
export function runtimeConfig(values: ConfigRecord): Config {
  return getCached(values).config;
}

export function apiBaseUrl(values: ConfigRecord): string {
  const cached = getCached(values);
  if (cached.baseUrl !== undefined) return cached.baseUrl;
  if (cached.baseUrlInvalid) throw new Error("Invalid Firecrawl API URL.");
  const endpoint = stringValue(values.baseUrl, provider.baseUrl).replace(TRAILING_SLASH, "");
  if (!validBaseUrl(endpoint)) {
    cached.baseUrlInvalid = true;
    throw new Error("Invalid Firecrawl API URL.");
  }
  cached.baseUrl = endpoint;
  return endpoint;
}

/** Resolve a key for one operation without persisting or exposing its value. */
export async function readApiKey(context: PluginContext, values: ConfigRecord): Promise<string | undefined> {
  const reference = values.apiKeySecret;
  if (reference === undefined) {
    const env = stringValue(values.apiKeyEnv, provider.keyEnv);
    return process.env[env]?.trim() || undefined;
  }

  const cached = getCached(values);
  if (cached.secretRef === undefined) {
    if (typeof reference !== "string") {
      cached.secretRef = null;
    } else {
      const match = secretReference.exec(reference);
      cached.secretRef = match ? { id: match[1]!, ...(match[2] ? { provider: match[2] } : {}) } : null;
    }
  }
  const ref = cached.secretRef;
  if (!ref) throw new Error("Invalid configured secret reference.");
  let providers: string[];
  try {
    providers = context.scopes.providers("secret@1");
  } catch {
    throw new Error("Could not read the configured Firecrawl secret.");
  }
  const secretProvider = ref.provider ?? (providers.length === 1 ? providers[0] : undefined);
  if (!secretProvider || !providers.includes(secretProvider)) {
    throw new Error("Could not read the configured Firecrawl secret.");
  }
  try {
    const result = await context.scopes.call("secret@1", secretProvider, "get", { id: ref.id }) as { value?: unknown };
    if (typeof result.value === "string" && result.value.trim()) return result.value.trim();
  } catch {
    // Provider errors may contain credential details.
  }
  throw new Error("Could not read the configured Firecrawl secret.");
}

/** Keep tool discovery events in sync with live config commits. */
export function watchToolConfig(context: PluginContext): () => void {
  return context.config.onChange(async (next, previous) => {
    const before = runtimeConfig(previous);
    const after = runtimeConfig(next);
    const enabledChanged = after.crawlEnabled !== before.crawlEnabled;
    const crawlLimitsChanged = next.defaultCrawlPages !== previous.defaultCrawlPages ||
      next.maxCrawlPages !== previous.maxCrawlPages;
    if (!enabledChanged && !crawlLimitsChanged) return;
    await context.emit(
      "tools@1",
      "ToolsChanged",
      {
        provider: context.name,
        reason: enabledChanged ? (after.crawlEnabled ? "added" : "removed") : "updated",
        added: enabledChanged && after.crawlEnabled ? ["web_crawl"] : [],
        removed: enabledChanged && !after.crawlEnabled ? ["web_crawl"] : [],
      },
      undefined,
      { editableFields: [] },
    ).catch(() => {});
  });
}
