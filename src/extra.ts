import { setTimeout as delay } from "node:timers/promises";
import type { Definition } from "./tools";
import { formatHits } from "./format";
import { ProviderError } from "./http";

interface Page {
  metadata?: { title?: string; sourceURL?: string; url?: string };
  markdown?: string;
}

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
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id))
      throw new ProviderError("Missing Firecrawl crawl ID.");
    const path = "/crawl/" + id;
    let complete = false;
    try {
      for (;;) {
        const result = (await http.get(path, signal)) as { status: string; data?: Page[]; next?: string };
        if (result.status === "completed") {
          complete = true;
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
        if (!["scraping", "queued", "pending"].includes(result.status))
          throw new ProviderError("Firecrawl crawl failed.");
        await delay(1500, undefined, { signal });
      }
    } finally {
      if (!complete) await http.cancel(path, AbortSignal.timeout(3000)).catch(() => {});
    }
  },
};
