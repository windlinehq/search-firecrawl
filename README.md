# windline-search-firecrawl

Independent `tools@1` plugin for Firecrawl. Its three tools are deferred by default. Windline Agent can discover them with `tool_search` and call them by provider and tool name.

## Install

Run from this checkout with Windline Core in the adjacent `core` directory.

```sh
bun ../core/bin/windline.ts plugin install --local "$PWD" --copy
bun ../core/bin/windline.ts config validate
```

## Interactive setup

Run `windline plugin search-firecrawl setup` in a terminal. Choose a credential source, set the default search mode and result count, then review and confirm the changes. Use `windline plugin search-firecrawl setup --help` for help.

Set `FIRECRAWL_API_KEY` in the Windline service environment and restart the service, or choose an existing `secret@1` reference. Only the variable name or the reference is stored in `config.toml`. Updating file-only settings from setup requires a Core version with CLI setup support. On older Core, use the operator settings below.

## Credentials and permissions

Set `FIRECRAWL_API_KEY` in the Windline service environment, or set `apiKeySecret` in this plugin's `config.toml` section to a `secret@1` reference such as `secret:ID:PROVIDER`. A configured secret reference takes priority over the environment variable. The plugin reads the key for each operation and does not put the key in config values, tool inputs, or run records. There is no local plaintext key store.

`baseUrl`, `apiKeyEnv`, and `apiKeySecret` are file-only fields. The Config UI exposes only the explicitly editable search, output, domain, timeout, and crawl fields. Use a trusted API base URL because Firecrawl receives the key.

Grant the Core user attached to `plugin:windline-search-firecrawl` these permissions to view and edit the plugin configuration and read a configured secret:

```sh
windline permission grant "$user" config.plugins.windline-search-firecrawl.read config.plugins.windline-search-firecrawl.write secret.plugin.windline-search-firecrawl.read
```

## Tools

Use this input to call a specific provider through Agent's `tool_call`.

```json
{"name":"windline-search-firecrawl/web_search","arguments":{"query":"Bun release notes","numResults":3,"includeDomains":["bun.sh"]}}
```

- `web_search` requires `query`. Optional fields include `numResults` (1 to 20), `includeDomains`, `excludeDomains`, `recency` (`day`, `week`, `month`, `year`) and `maxCharacters` per result. Use `categories` to select `research`, `pdf` or `developer`. If both domain lists are supplied, the include list takes precedence. Set `contents` to `highlights` (default) or `text` for scraped Markdown.
- `web_fetch` accepts `urls`, an array of 1 to 10 HTTP(S) URLs, plus optional `maxCharacters` per page. Results are numbered with their source URLs. Failed pages are listed separately.
- `web_crawl` takes a site `url`, optional page `limit` (1 to 10, default 5) and optional `maxCharacters` per page. It submits a [Firecrawl crawl](https://docs.firecrawl.dev/api-reference/endpoint/crawl-post), polls until completion and requests remote cancellation on interruption. It reports when more pages exist beyond the first response. Search and fetch can attempt keyless access. Crawling requires a key.

Tool arguments go to Firecrawl. Calls may consume credits, including calls interrupted after dispatch. Agent's usual approvals apply. The plugin keeps active calls and the 64 most recent finished calls in memory. Only the calling plugin or a principal with the corresponding `tools.runs.read` or `tools.runs.manage` permission can inspect or cancel them.

## Configuration

All configuration is stored by Core in `config.toml`. These fields are optional; the values shown are the plugin's runtime fallbacks and the schema's UI hints. Core does not add the defaults to the file.

```toml
[windline-search-firecrawl]
baseUrl = "https://api.firecrawl.dev/v2"
apiKeyEnv = "FIRECRAWL_API_KEY"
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

The Config UI applies editable fields after Save. Supported search modes are `web` and `news`. Character limits range from 100 to 50,000. Fetched and crawled pages default to four times the excerpt size, capped at 50,000 characters. `extendedTimeoutMs` applies to `web_crawl`.

Domain defaults accept up to 100 unique hostnames such as `docs.example.org`. If a call supplies either domain filter, its filters replace both defaults for that call. These defaults do not restrict access to sites. Firecrawl uses the include list when both are present.

Turn off `crawlEnabled` to hide `web_crawl` and reject new calls immediately. Calls already running continue. Set the default and maximum page counts from 1 to 10. Omitting `limit` uses the smaller of those two settings. Explicit counts above the configured maximum are rejected before contacting the API.

## Development

Run `bun install --frozen-lockfile`, `bun run typecheck` and `bun test`. Tests use local responses and a temporary Windline home. The provider adapter and mapping tests were adapted from `valet-search-firecrawl` under AGPL-3.0.
