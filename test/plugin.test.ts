import { expect, test } from "bun:test";
import type { ConfigHandle, ConfigRecord, PluginContext } from "@windline/sdk";
import { provider } from "../src/provider";
import { runtimeConfig, validateConfig, watchToolConfig } from "../src/config";
import { tools } from "../src/runs";
import { extra } from "../src/extra";
import { kernel } from "./fixture";

const caller = { caller: "plugin:agent" };
const stranger = { caller: "plugin:other" };
const name = "windline-search-" + provider.id;
const proof = { delegation: "test" };

function frozen<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) frozen(child);
    Object.freeze(value);
  }
  return value;
}

function configHandle(initial: ConfigRecord = {}) {
  let current = frozen(structuredClone(initial));
  const listeners = new Set<(next: ConfigRecord, previous: ConfigRecord) => void | Promise<void>>();
  const handle = {
    get: () => current,
    onChange(listener: (next: ConfigRecord, previous: ConfigRecord) => void | Promise<void>) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onInvalidate: () => () => {},
    invalidate() {},
    async list() { return []; },
    async describe() { throw new Error("Not used in this test."); },
    async patch() { throw new Error("Not used in this test."); },
    async action() { throw new Error("Not used in this test."); },
  } as unknown as ConfigHandle;
  return {
    handle,
    async update(patch: ConfigRecord) {
      const previous = current;
      current = frozen({ ...current, ...structuredClone(patch) });
      await Promise.all([...listeners].map((listener) => listener(current, previous)));
    },
  };
}

function context(
  baseUrl: string,
  values: ConfigRecord = {},
  extras: {
    providers?: () => string[];
    call?: (...args: unknown[]) => Promise<unknown>;
  } = {},
) {
  const config = configHandle({ baseUrl, apiKeyEnv: "WINDLINE_FIRECRAWL_TEST_KEY", ...values });
  const events: unknown[] = [];
  const ctx = {
    name,
    dataDir: "/tmp/windline-search-firecrawl-test",
    config: config.handle,
    permissions: {
      check: ({ principal }: { principal?: string }) => ({
        allowed: principal !== stranger.caller,
        userId: "owner",
      }),
    },
    tokens: {
      verifyDelegation(value: string) {
        if (value !== proof.delegation) throw new Error("Invalid delegation");
        return { userId: "owner", plugin: name };
      },
    },
    scopes: {
      providers: extras.providers ?? (() => []),
      call: extras.call ?? (async () => { throw new Error("Unexpected scope call."); }),
    },
    async emit(scope: string, event: string, data: unknown) {
      events.push({ scope, event, data });
      return { cancelled: false, errors: [], cancels: [] };
    },
  } as unknown as PluginContext;
  return { ctx, config, events };
}

test("tools read environment credentials per call and keep them out of run records", async () => {
  const headers: (string | null)[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      headers.push(req.headers.get(kernel.authHeader));
      return Response.json(kernel.reply);
    },
  });
  const previous = process.env.WINDLINE_FIRECRAWL_TEST_KEY;
  process.env.WINDLINE_FIRECRAWL_TEST_KEY = "kernel-key";
  const { ctx } = context(server.url.href);
  const runs = tools(ctx);
  try {
    const scope = runs.scope;
    const req = { callId: "first", name: "web_search", input: { query: "test" }, sessionId: "a" };
    const result = await scope.invokeTool(caller, req);
    expect(result.content).toEqual([{ type: "text", text: kernel.output }]);
    expect((await scope.invokeTool(caller, req)).errorCode).toBe("TOOL_INVALID_INPUT");
    expect(await scope.getToolRun(stranger, req.callId)).toBeNull();
    expect(await scope.listToolRuns(stranger)).toEqual([]);
    expect(await scope.listToolRuns(caller, { sessionId: "b" })).toEqual([]);
    expect(await scope.getToolRun(caller, req.callId)).toMatchObject({ status: "completed", result });
    process.env.WINDLINE_FIRECRAWL_TEST_KEY = "rotated-key";
    await scope.invokeTool(caller, { ...req, callId: "second" });
    expect(headers).toEqual(["Bearer kernel-key", "Bearer rotated-key"]);
    expect(JSON.stringify(await scope.listToolRuns(caller))).not.toContain("kernel-key");
    expect(JSON.stringify(await scope.listToolRuns(caller))).not.toContain("rotated-key");
  } finally {
    await runs.close();
    if (previous === undefined) delete process.env.WINDLINE_FIRECRAWL_TEST_KEY;
    else process.env.WINDLINE_FIRECRAWL_TEST_KEY = previous;
  }
});

test("validates arguments, delegation and tool identity before dispatch", async () => {
  const { ctx } = context("http://127.0.0.1:1");
  const runs = tools(ctx);
  const scope = runs.scope;
  try {
    const req = { name: "web_search", callId: "check", input: { query: "test" } };
    expect((await scope.invokeTool(caller, { ...req, name: "other" })).errorCode).toBe("TOOL_NOT_FOUND");
    expect((await scope.invokeTool(caller, { ...req, delegation: "bad" })).errorCode).toBe(
      "TOOL_PERMISSION_DENIED",
    );
    expect((await scope.invokeTool(caller, { ...req, ...proof, ownerUserId: "someone" })).errorCode).toBe(
      "TOOL_PERMISSION_DENIED",
    );
    for (const input of [{ query: " " }, { query: "q", numResults: 99 }, { query: "q", apiKey: "key" }])
      expect((await scope.invokeTool(caller, { ...req, input })).errorCode).toBe("TOOL_INVALID_INPUT");
    for (const urls of [
      [],
      ["file:///tmp/a"],
      ["https://user:pass@example.org"],
      Array(11).fill("https://example.org"),
    ])
      expect((await scope.invokeTool(caller, { ...req, name: "web_fetch", input: { urls } })).errorCode).toBe(
        "TOOL_INVALID_INPUT",
      );
    expect(await scope.listToolRuns(caller)).toEqual([]);
  } finally {
    await runs.close();
  }
});

test("resolves secret references on demand and keeps key values out of tool records", async () => {
  const headers: (string | null)[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      headers.push(req.headers.get(kernel.authHeader));
      return Response.json(kernel.reply);
    },
  });
  let key = "first-secret";
  const { ctx } = context(
    server.url.href,
    { apiKeySecret: "secret:search-key:vault" },
    {
      providers: () => ["other", "vault"],
      async call(...args) {
        expect(args).toEqual(["secret@1", "vault", "get", { id: "search-key" }]);
        return { value: key };
      },
    },
  );
  const runs = tools(ctx);
  try {
    await runs.scope.invokeTool(caller, { callId: "secret-one", name: "web_search", input: { query: "test" } });
    key = "second-secret";
    await runs.scope.invokeTool(caller, { callId: "secret-two", name: "web_search", input: { query: "test" } });
    expect(headers).toEqual(["Bearer first-secret", "Bearer second-secret"]);
    const records = JSON.stringify(await runs.scope.listToolRuns(caller));
    expect(records).not.toContain("first-secret");
    expect(records).not.toContain("second-secret");
  } finally {
    await runs.close();
  }
});

test("cancellation and timeout interrupt pending configured-secret lookup", async () => {
  let started!: () => void;
  const lookupStarted = new Promise<void>((resolve) => { started = resolve; });
  let finishLookup!: (value: unknown) => void;
  const lookup = new Promise<unknown>((resolve) => { finishLookup = resolve; });
  const { ctx } = context(
    "http://127.0.0.1:1",
    { apiKeySecret: "secret:search-key:vault" },
    { providers: () => ["vault"], call: () => { started(); return lookup; } },
  );
  const runs = tools(ctx);
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      return new Promise<Response>((resolve) => {
        req.signal.addEventListener("abort", () => resolve(Response.json(kernel.reply)), { once: true });
      });
    },
  });
  const timeoutContext = context(server.url.href);
  const timeoutRuns = tools(timeoutContext.ctx);
  try {
    const req = { name: "web_search", callId: "cancel", input: { query: "test" } };
    const pending = runs.scope.invokeTool(caller, req);
    await lookupStarted;
    expect(await runs.scope.cancelToolRun(stranger, req.callId)).toBe(false);
    expect(await runs.scope.cancelToolRun(caller, req.callId)).toBe(true);
    expect((await pending).errorCode).toBe("TOOL_ABORTED");
    expect((await runs.scope.invokeTool(caller, { ...req, callId: "signal", signal: AbortSignal.abort() })).errorCode)
      .toBe("TOOL_ABORTED");
    const timeout = await timeoutRuns.scope.invokeTool(caller, {
      ...req,
      callId: "timeout",
      timeoutMs: 15,
    });
    expect(timeout.errorCode).toBe("TOOL_TIMEOUT");
    const last = runs.scope.invokeTool(caller, { ...req, callId: "unload" });
    await runs.close();
    expect((await last).errorCode).toBe("TOOL_PROVIDER_UNLOADED");
  } finally {
    finishLookup({ value: "key" });
    await timeoutRuns.close();
    await runs.close();
  }
});

test("API errors and redirects never echo keys or forward credentials", async () => {
  const requests: string[] = [];
  using server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req) {
      requests.push(new URL(req.url).pathname);
      if (requests.length === 1) return new Response("secret-api-key", { status: 401 });
      return Response.redirect(new URL("/elsewhere", req.url), 307);
    },
  });
  const previous = process.env.WINDLINE_FIRECRAWL_TEST_KEY;
  process.env.WINDLINE_FIRECRAWL_TEST_KEY = "secret-api-key";
  const { ctx } = context(server.url.href);
  const runs = tools(ctx);
  try {
    for (const callId of ["auth", "redirect"]) {
      const result = await runs.scope.invokeTool(caller, { callId, name: "web_search", input: { query: "test" } });
      expect(result.errorCode).toBe("TOOL_EXECUTION_ERROR");
      expect(JSON.stringify(result)).not.toContain("secret-api-key");
    }
    expect(requests).toEqual(["/search", "/search"]);
  } finally {
    await runs.close();
    if (previous === undefined) delete process.env.WINDLINE_FIRECRAWL_TEST_KEY;
    else process.env.WINDLINE_FIRECRAWL_TEST_KEY = previous;
  }
});

test("validates config values and preserves live crawl tool events", async () => {
  expect(runtimeConfig({ includeDomains: ["docs.example.org"] }).includeDomains).toEqual(["docs.example.org"]);
  expect(() => validateConfig({ includeDomains: ["https://example.org"] })).toThrow("hostnames");
  expect(() => validateConfig({ includeDomains: ["a.test", "A.TEST"] })).toThrow("hostnames");
  expect(() => validateConfig({ apiKeySecret: "raw-api-key" })).toThrow("secret@1 reference");
  expect(() => validateConfig({ baseUrl: "https://user:pass@example.org" })).toThrow("HTTP(S)");

  const { ctx, config, events } = context("http://127.0.0.1:1", {
    includeDomains: ["docs.example.org"],
    crawlEnabled: true,
    defaultCrawlPages: 2,
    maxCrawlPages: 4,
  });
  const stop = watchToolConfig(ctx);
  const runs = tools(ctx);
  try {
    expect(await runs.scope.getTool(caller, extra.name)).toMatchObject({
      inputSchema: { properties: { limit: { default: 2, maximum: 4 } } },
    });
    await config.update({ crawlEnabled: false });
    expect((await runs.scope.listTools(caller)).map((tool) => tool.name)).toEqual(["web_search", "web_fetch"]);
    expect((await runs.scope.invokeTool(caller, {
      name: extra.name,
      callId: "disabled",
      input: { url: "https://a.test" },
    })).errorCode).toBe("TOOL_NOT_FOUND");
    await config.update({ crawlEnabled: true });
    expect(await runs.scope.getTool(caller, extra.name)).toMatchObject({ name: extra.name });
    await config.update({ maxCrawlPages: 2 });
    expect(await runs.scope.getTool(caller, extra.name)).toMatchObject({
      inputSchema: { properties: { limit: { default: 2, maximum: 2 } } },
    });
    await config.update({ defaultCrawlPages: 5 });
    expect(await runs.scope.getTool(caller, extra.name)).toMatchObject({
      inputSchema: { properties: { limit: { default: 2, maximum: 2 } } },
    });
    await config.update({ defaultCrawlPages: 1 });
    expect(await runs.scope.getTool(caller, extra.name)).toMatchObject({
      inputSchema: { properties: { limit: { default: 1, maximum: 2 } } },
    });
    expect(events).toEqual([
      { scope: "tools@1", event: "ToolsChanged", data: { provider: name, reason: "removed", added: [], removed: [extra.name] } },
      { scope: "tools@1", event: "ToolsChanged", data: { provider: name, reason: "added", added: [extra.name], removed: [] } },
      { scope: "tools@1", event: "ToolsChanged", data: { provider: name, reason: "updated", added: [], removed: [] } },
      { scope: "tools@1", event: "ToolsChanged", data: { provider: name, reason: "updated", added: [], removed: [] } },
      { scope: "tools@1", event: "ToolsChanged", data: { provider: name, reason: "updated", added: [], removed: [] } },
    ]);
  } finally {
    stop();
    await runs.close();
  }
});
