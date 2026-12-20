import { setTimeout as delay } from "node:timers/promises";
import type { Definition } from "./tools";
import { formatHits } from "./format";
import { ProviderError } from "./http";

interface Page {
  metadata?: { title?: string; sourceURL?: string; url?: string };
  markdown?: string;
}

const CRAWL_ID = /^[A-Za-z0-9_-]+$/;
const ACTIVE_STATUSES = new Set(["scraping", "queued", "pending"]);

export const extra: Definition = {
  name: "web_crawl",
  tags: ["crawl", "website", "links", "documentation", "markdown"],
  description:
    "Crawl linked pages on one site with Firecrawl. Requires a key. Each page may consume credits.",
  required: ["url"],
  properties: {
    url: { type: "string", pattern: "^https?://[^\\s]+$", maxLength: 8192 },
    limit: { type: "integer", minimum: 1, maximum: 10 },
  },
  async execute({ url, limit: requested, maxCharacters }, config, http, signal) {
    const limit = requested ?? config.defaultCrawlPages;
    const { id } = (await http.post(
      "/crawl",
      {
        url,
        limit,
        allowExternalLinks: false,
        scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
      },
      signal,
    )) as { id: string };
    if (typeof id !== "string" || !CRAWL_ID.test(id))
      throw new ProviderError("Missing Firecrawl crawl ID.");
    const path = "/crawl/" + id;
    let shouldCancel = true;
    let waitMs = 500;
    try {
      for (;;) {
        const result = (await http.get(path, signal)) as { status: string; data?: Page[]; next?: string };
        if (result.status === "completed") {
          shouldCancel = false;
          const hits = (result.data ?? []).slice(0, limit).flatMap((page) => {
            const link = page.metadata?.sourceURL || page.metadata?.url;
            return link ? [{ url: link, title: page.metadata?.title, text: page.markdown }] : [];
          });
          if (!hits.length) throw new ProviderError("Firecrawl returned no pages.");
          return (
            formatHits(hits, maxCharacters ?? Math.min(50000, config.maxCharacters * 4)) +
            (result.next ? "\n\nAdditional pages omitted." : "")
          );
        }
        if (!ACTIVE_STATUSES.has(result.status)) {
          shouldCancel = false;
          throw new ProviderError("Firecrawl crawl failed.");
        }
        await delay(waitMs, undefined, { signal });
        waitMs = Math.min(4000, Math.round(waitMs * 1.5));
      }
    } finally {
      if (shouldCancel) await http.cancel(path, AbortSignal.timeout(3000)).catch(() => {});
    }
  },
};
