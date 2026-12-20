import type { Hit, Provider, Recency } from "./types";

interface WebResult {
  title?: string | null;
  url: string;
  description?: string;
  markdown?: string;
}

interface NewsResult {
  title?: string | null;
  url: string;
  snippet?: string;
  date?: string;
}

interface SearchResponse {
  data?: { web?: WebResult[]; news?: NewsResult[] };
}

interface ScrapeResponse {
  data?: { markdown?: string; metadata?: { title?: string; sourceURL?: string; url?: string } };
}

const CATEGORIES = ["research", "pdf", "developer"];
const TBS: Record<Recency, string> = { day: "qdr:d", week: "qdr:w", month: "qdr:m", year: "qdr:y" };

export const provider: Provider = {
  id: "firecrawl",
  label: "Firecrawl",
  keyEnv: "FIRECRAWL_API_KEY",
  baseUrl: "https://api.firecrawl.dev/v2",
  modes: ["web", "news"],
  defaultMode: "web",
  maxResults: 20,
  searchProps: {
    categories: {
      type: "array",
      items: { type: "string", enum: CATEGORIES },
      description: "Restrict to research sites, PDFs, or the developer index (issues, PRs, READMEs).",
    },
    contents: {
      type: "string",
      enum: ["highlights", "text"],
      description: "Search snippets per result (default), or the full page as markdown (costs more credits).",
    },
  },
  headers: (key) => ({ authorization: `Bearer ${key}` }),
  async search(req, http) {
    const { categories, contents = "highlights" } = req.input;
    const body: Record<string, unknown> = {
      query: req.query,
      limit: req.numResults,
      sources: [req.mode],
    };
    // Firecrawl rejects both domain lists together; the allow-list wins.
    if (req.includeDomains) body.includeDomains = req.includeDomains;
    else if (req.excludeDomains) body.excludeDomains = req.excludeDomains;
    if (req.recency) body.tbs = TBS[req.recency];
    const cats = Array.isArray(categories) ? categories.filter((c) => CATEGORIES.includes(c)) : [];
    if (cats.length > 0) body.categories = cats;
    if (contents === "text") body.scrapeOptions = { formats: ["markdown"], onlyMainContent: true };
    const res = (await http.post("/search", body, req.signal)) as SearchResponse;
    const web: Hit[] = (res.data?.web ?? []).map((r) => ({
      title: r.title,
      url: r.url,
      text: contents === "text" ? r.markdown || r.description : r.description,
    }));
    const news: Hit[] = (res.data?.news ?? []).map((r) => ({
      title: r.title,
      url: r.url,
      date: r.date,
      text: r.snippet,
    }));
    return { hits: [...web, ...news] };
  },
  async fetch(req, http) {
    const outcomes = await Promise.all(
      req.urls.map(async (url): Promise<{ hit: Hit } | { error: string }> => {
        try {
          const res = (await http.post(
            "/scrape",
            { url, formats: ["markdown"], onlyMainContent: true },
            req.signal,
          )) as ScrapeResponse;
          const markdown = res.data?.markdown;
          if (markdown) return { hit: { title: res.data?.metadata?.title, url, text: markdown } };
          return { error: `${url}: no content` };
        } catch (e) {
          return { error: `${url}: ${e instanceof Error ? e.message : String(e)}` };
        }
      }),
    );
    const hits: Hit[] = [];
    const failed: string[] = [];
    for (let i = 0; i < outcomes.length; i++) {
      const outcome = outcomes[i]!;
      if ("hit" in outcome) hits.push(outcome.hit);
      else failed.push(outcome.error);
    }
    return { hits, failed };
  },
};
