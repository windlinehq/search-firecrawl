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

function validDomains(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 100) return false;
  const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
  return value.every((host) =>
    typeof host === "string" &&
    host.length <= 255 &&
    host.split(".").every((part) => label.test(part)),
  ) && new Set(value.map((host) => host.toLowerCase())).size === value.length;
}

function validBaseUrl(value: unknown): value is string {
  if (typeof value !== "string" || !/^https?:\/\/[^\s]+$/.test(value)) return false;
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}

const secretReference = /^secret:([^:\s]+)(?::([^:\s]+))?$/;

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
      (typeof values.apiKeyEnv !== "string" || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(values.apiKeyEnv))) {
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

/** Use explicit fallbacks because Core does not insert JSON Schema defaults. */
export function runtimeConfig(values: ConfigRecord): Config {
  const maxCrawlPages = numberValue(values.maxCrawlPages, defaults.maxCrawlPages);
  return {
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
  };
}

export function apiBaseUrl(values: ConfigRecord): string {
  const endpoint = stringValue(values.baseUrl, provider.baseUrl).replace(/\/+$/, "");
  if (!validBaseUrl(endpoint)) throw new Error("Invalid Firecrawl API URL.");
  return endpoint;
}

/** Resolve a key for one operation without persisting or exposing its value. */
export async function readApiKey(context: PluginContext, values: ConfigRecord): Promise<string | undefined> {
  const reference = values.apiKeySecret;
  if (reference === undefined) {
    const env = stringValue(values.apiKeyEnv, provider.keyEnv);
    return process.env[env]?.trim() || undefined;
  }

  if (typeof reference !== "string") throw new Error("Invalid configured secret reference.");
  const match = secretReference.exec(reference);
  if (!match) throw new Error("Invalid configured secret reference.");
  const [, id, selectedProvider] = match;
  let providers: string[];
  try {
    providers = context.scopes.providers("secret@1");
  } catch {
    throw new Error("Could not read the configured Firecrawl secret.");
  }
  const secretProvider = selectedProvider ?? (providers.length === 1 ? providers[0] : undefined);
  if (!secretProvider || !providers.includes(secretProvider)) {
    throw new Error("Could not read the configured Firecrawl secret.");
  }
  try {
    const result = await context.scopes.call("secret@1", secretProvider, "get", { id }) as { value?: unknown };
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
