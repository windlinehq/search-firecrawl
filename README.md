# windline-search-firecrawl

Independent `tools@1` and `settings@1` plugin for Firecrawl. All three tools are deferred by default. Windline Agent can discover them with `tool_search` and call them by provider and tool name.

## Install

Run from this checkout with Windline Core in the adjacent `core` directory.

```sh
bun ../core/bin/windline.ts plugin install --local "$PWD" --copy
bun ../core/bin/windline.ts config validate
```

Set `FIRECRAWL_API_KEY` in the Windline service environment or enter a key in **Firecrawl Search** in Settings. A saved key takes priority. Settings stores a secret reference when possible. The local fallback is plaintext in the plugin’s private `settings.json` with mode 0600. Clear it to use the configured fallback. For a Windline secret, set `apiKeySecret = "secret:ID:PROVIDER"` in the plugin section. This replaces environment lookup and requires access to that secret through `secret@1`.

## Windline secret storage

The plugin prefers `windline-localsecret`. Otherwise it uses the sole active `secret@1` provider. With no provider, new credentials use the existing local storage. A saved reference stays pinned to its provider. If access fails, restore the provider or its permissions and retry.

Grant the Core user attached to `plugin:windline-search-firecrawl` the three permissions below. Set `user` to that user ID. If this principal has no user yet, create a dedicated one and attach it first.

```sh
windline permission grant "$user" secret.plugin.windline-search-firecrawl.read secret.plugin.windline-search-firecrawl.write secret.plugin.windline-search-firecrawl.delete
windline plugin search-firecrawl migrate-secrets
```

Run the migration with the runtime stopped, then start it again. The command verifies each plugin-managed credential before removing its local value. It is safe to repeat. It leaves environment variables, explicit config and host logins alone.

## Tools

Use this input to call a specific provider through Agent's `tool_call`.

```json
{"name":"windline-search-firecrawl/web_search","arguments":{"query":"Bun release notes","numResults":3,"includeDomains":["bun.sh"]}}
```

- `web_search` requires `query`. Optional fields include `numResults` (1 to 20), `includeDomains`, `excludeDomains`, `recency` (`day`, `week`, `month`, `year`) and `maxCharacters` per result. Use `categories` to select `research`, `pdf` or `developer`. If both domain lists are supplied, the include list takes precedence. Set `contents` to `highlights` (default) or `text` for scraped Markdown.
- `web_fetch` accepts `urls`, an array of 1 to 10 HTTP(S) URLs, plus optional `maxCharacters` per page. Results are numbered with their source URLs. Failed pages are listed separately.
- `web_crawl` takes a site `url`, optional page `limit` (1 to 10, default 5) and optional `maxCharacters` per page. It submits a [Firecrawl crawl](https://docs.firecrawl.dev/api-reference/endpoint/crawl-post), polls until completion and requests remote cancellation on interruption. It reports when more pages exist beyond the first response. Search and fetch can attempt keyless access. Crawling requires a key.

Tool arguments go to Firecrawl. Calls may consume credits, including calls interrupted after dispatch. Agent's usual approvals apply. The plugin keeps active calls and the 64 most recent finished calls in memory. Only the calling plugin or a principal with the corresponding `tools.runs.read` or `tools.runs.manage` permission can inspect or cancel them.

## Defaults

The following settings are optional. Supported search modes are `web`, `news`.

```toml
[windline-search-firecrawl]
apiKeyEnv = "FIRECRAWL_API_KEY"
baseUrl = "https://api.firecrawl.dev/v2"
mode = "web"
numResults = 8
includeDomains = []
excludeDomains = []
crawlEnabled = true
defaultCrawlPages = 5
maxCrawlPages = 10
maxCharacters = 2000
timeoutMs = 30000
extendedTimeoutMs = 120000
```

Use a trusted API base URL because it receives the key. Settings can override the mode, result count, excerpt size and timeouts for future calls. The extended timeout applies to `web_crawl`. Character limits range from 100 to 50,000. Page text and synthesized answers default to four times the excerpt size, capped at 50,000.

Save **Domains to include** and **Domains to exclude** to set defaults for `web_search`. Each list accepts up to 100 unique hostnames such as `docs.example.org`. If a call supplies either domain filter, its filters replace both defaults for that call. These settings do not restrict access to sites. Firecrawl uses the include list when both are present.

Turn off **Enable web crawling** to hide `web_crawl` and reject new calls immediately. Calls already running continue. Set the default and maximum page counts from 1 to 10. Omitting `limit` uses the smaller of those two settings. Explicit counts above the configured maximum are rejected before contacting the API.

## Development

Run `bun install --frozen-lockfile`, `bun run typecheck` and `bun test`. Tests use local responses and a temporary Windline home. The provider adapter and mapping tests were adapted from `valet-search-firecrawl` under AGPL-3.0.
