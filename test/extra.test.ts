import { expect, test } from "bun:test";
import { extra } from "../src/extra";
import { defaults } from "../src/settings";
import { fakeApi } from "./helpers";

const input = { url: "https://a.test", limit: 2 };

test("crawl checks the returned ID on the same API host and formats pages", async () => {
  const { seen, client } = fakeApi((path) =>
    path === "/crawl"
      ? { id: "id-1", url: "https://untrusted.test" }
      : {
          status: "completed",
          data: [{ metadata: { sourceURL: "https://a.test" }, markdown: "Hello" }],
        },
  );
  const result = await extra.execute(input, defaults, client, AbortSignal.timeout(500));
  expect(seen[0]).toMatchObject({ path: "/crawl", body: { limit: 2, allowExternalLinks: false } });
  expect(seen[1]).toMatchObject({ method: "GET", path: "/crawl/id-1" });
  expect(result).toBe("[1] https://a.test\nHello");
});

test("aborting a crawl requests remote cancellation", async () => {
  const { seen, client } = fakeApi((path) => (path === "/crawl" ? { id: "id-1" } : { status: "scraping" }));
  await expect(extra.execute(input, defaults, client, AbortSignal.timeout(30))).rejects.toThrow();
  expect(seen[2]).toMatchObject({ method: "DELETE", path: "/crawl/id-1" });
});

test("keyless search omits auth and crawl requires a key", async () => {
  const { seen, client } = fakeApi(() => ({ data: {} }), "");
  await client.post("/search", {}, AbortSignal.timeout(500));
  expect(seen[0]?.headers.has("authorization")).toBe(false);
  await expect(extra.execute(input, defaults, client, AbortSignal.timeout(500))).rejects.toThrow("API key");
  expect(seen).toHaveLength(1);
});

test("crawl sends the configured page default when omitted", async () => {
  const { client, seen } = fakeApi((path) => path === "/crawl" ? { id: "job" } : {
    status: "completed", data: [{ metadata: { sourceURL: "https://a.test" }, markdown: "Hello" }],
  });
  await extra.execute({ url: "https://a.test" }, { ...defaults, defaultCrawlPages: 3 }, client, AbortSignal.timeout(500));
  expect(seen[0]?.body.limit).toBe(3);
});
