# opencode-deepseek-websearch

[![Version v1.0.0](https://img.shields.io/badge/version-v1.0.0-blue)](https://github.com/JOEYZYC/opencode-deepseek-websearch/releases/tag/v1.0.0)
[![License: MIT](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![CI](https://github.com/JOEYZYC/opencode-deepseek-websearch/actions/workflows/ci.yml/badge.svg)](https://github.com/JOEYZYC/opencode-deepseek-websearch/actions/workflows/ci.yml)

**English** | [简体中文](README.zh-CN.md) | [Changelog](CHANGELOG.md)

This unofficial OpenCode v2 plugin registers `deepseek` as a provider for the built-in `websearch` tool and `deepseek.fetch` as a separate tool for reading pages. It calls DeepSeek's standalone APIs, not a model. It does not replace the host's fetch tool.

## Compatibility and stability

The supported SDK range is `@opencode/plugin >=2.0.32 <3`, based on the plugin interfaces. Runtime checks used OpenCode 2.5.1, where the direct tool appears as `deepseek_fetch`. This does not imply end-to-end testing on every host version.

Starting with **v1.0.0**, the stable 1.x public contract covers the plugin ID `deepseek.web`, the `deepseek` search provider, the documented options and key lookup, and the `deepseek.fetch` registration, `{ url }` input and Markdown output. Under [SemVer](https://semver.org/), breaking changes require a new major version. Host-specific tool names, permissions, previews and storage, and DeepSeek's service behavior are outside this contract.

## Install v1.0.0

For explicit configuration, clone outside OpenCode's auto-loaded plugin directories:

```bash
git clone --branch v1.0.0 https://github.com/JOEYZYC/opencode-deepseek-websearch.git
```

### Upgrading from v0.2.0

Search behavior is unchanged. For Fetch:

1. Point the existing plugin entry at the v1.0.0 checkout instead of loading both versions.
2. Remove `maxFetchChars` from `plugins[].options` and restart OpenCode. The plugin ignores any leftover value. It no longer clips Fetch by character count; the host controls previews via `tool_output`.
3. Find Fetch in the host's direct tools, not the Code Mode catalog (`codemode: false`). The visible name and applicable permission rules may change. Check permissions for both Fetch and `read`.

### Choose your search provider

The plugin (`deepseek.web`) **no longer sets the default provider**. If you relied on that behavior, including with directory auto-loading, merge `"provider": "deepseek"` into your existing `websearch` object and restart OpenCode. Keep other settings. If you already chose DeepSeek, no change is needed. To keep another provider, leave its value intact. Without an explicit choice, OpenCode decides. Registration of `deepseek.fetch` is independent of this choice.

## Configuration

Use a DeepSeek API key with access to the tools endpoints. Check your host version's configuration schema. Example `opencode.jsonc` for a local checkout:

```json
{
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-deepseek-websearch",
      "options": { "count": 8, "timeoutMs": 30000 }
    }
  ],
  "websearch": { "provider": "deepseek" }
}
```

Replace `package` with the absolute path to the local checkout. Append the entry to any existing `plugins` list. Do not load the same plugin both explicitly and through auto-loading.

**Directory discovery in OpenCode 2.5.1:** auto-loaded plugins receive empty `options`, so `DEEPSEEK_API_KEY` is required and the plugin uses its defaults. Use explicit configuration as above for `apiKeyFile` or custom limits.

Make `DEEPSEEK_API_KEY` available to the OpenCode process. Alternatively, add `"apiKeyFile": "/absolute/path/to/deepseek.key"` to `options`. Setup reads the key once, trimming surrounding whitespace. A nonblank environment value takes precedence; otherwise the plugin reads the UTF-8 file if configured. Without a usable key, setup fails. Restart after changing the key or options.

### `plugins[].options`

| Option | Default | Meaning and accepted values |
|---|---:|---|
| `apiKeyFile` | — | Path to a key file; use an absolute path |
| `count` | 8 | Requested hits; truncate finite numbers toward zero, then clamp to 1–50. Other values use 8. The API default is 10; this plugin sends an explicit count. |
| `timeoutMs` | 30000 | Milliseconds per request, including reading the body; 1–120000 |
| `maxSnippetChars` | 300 | Per snippet; 1–10000 |
| `maxSummaryChars` | 1200 | Per summary; 1–10000 |
| `maxSearchChars` | 12000 | Combined search `content` across all hits; 1–100000 |

`timeoutMs` and the three search limits above must be integers in range or setup fails. Search limits count Unicode code points, including any truncation marker (`…`). They do not limit download bytes or guarantee a token count.

## Requests and results

The plugin sends inputs to `https://api.deepseek.com`. Do not submit secrets in queries or URLs, including signed links. Invalid inputs are rejected before sending.

**Search** — `POST /v1/tools/search` sends `{ query, count, need_content: false }`. A string query must contain 1–128 code points after trimming. Longer queries are rejected, not shortened.

- An empty `results` array is valid. Invalid URLs are skipped; a nonempty array with no usable hits is an error. Exact duplicate URLs keep the first hit in response order. Missing titles fall back to the URL. Parseable dates become `time.published` in milliseconds since the Unix epoch; otherwise the field is omitted.
- After trimming, identical snippet and summary text uses only the summary. Repeated nonempty summaries appear only once across hits. Distinct snippets and summaries are clipped separately and joined with a blank line. That separator counts toward the total search budget; URLs, titles and timestamps do not. Later hits retain their links even if their `content` is empty.

**Fetch** — `deepseek.fetch` sends `POST /v1/tools/fetch` with input such as:

```json
{ "url": "https://docs.python.org/3/tutorial/introduction.html" }
```

Use an absolute HTTP(S) URL with a host, no embedded credentials, whitespace or backslashes, and at most 8192 code points. The plugin sends the original URL. Output is `# <title>`, a blank line and the full Markdown returned by DeepSeek, which may not cover the entire source page. The title falls back to the URL. A blank string body produces `No content.`; missing or non-string content is an error.

**Fetch download limit:** The plugin accepts at most **5 MiB (5,242,880 bytes)** for the decompressed Fetch JSON response body, including JSON structure and escapes. Larger responses fail without parsing partial JSON. This is a plugin safeguard, not a DeepSeek limit, a character budget or a preview setting.

### Continue reading a long Fetch result

OpenCode 2.5.1 defaults to a preview of **2,000 lines or 50 KiB (51,200 bytes)**, whichever comes first. The host's `tool_output` settings can change these limits. If either is exceeded, the host may write the full output to disk. The plugin does not save a copy.

If the host reports a successful save, follow its prompt and use `read` on the indicated file with a starting line (`offset`) and line count (`limit`). **Do not call Fetch again** to continue reading. If saving fails (for example, due to low disk space), only the preview may remain. Read permissions and file retention can prevent later access, and `read` may truncate very long individual lines.

## Failures and cancellation

OpenCode 2.5.1 may replace a specific native `websearch` error with a generic message. When you explicitly select `deepseek`, do not rely on automatic fallback to another provider.

The plugin rejects API redirects, never retries and never switches providers itself. A pre-cancelled call sends nothing. Cancellation during the request or body read raises `AbortError`; the plugin deadline raises `TimeoutError`, whichever fires first.

Network failures, invalid JSON, malformed responses and API error envelopes are errors, not empty results. Plugin errors use controlled messages, not raw response bodies, underlying exception text, headers, keys, paths, queries or URLs. Successful results still include source links.

- **400**: check input. **401**: check authentication. **402**: check balance.
- **403**: access denied; for Fetch this can be an access policy, not necessarily a key issue. **Fetch 404**: no usable page content.
- **429**: reduce request frequency. **5xx**: check service availability and try later.

## Cost and limits

As of 2026-12-15, the standalone APIs each cost **CNY 5 per 1,000 HTTP 200 requests with results**. Failed requests, empty results and timeouts are not billed under the service's rules. Per-account limits are independent: **Search 100 QPS, Fetch 25 QPS**. Fetch also limits requests by target domain. Check the current [Search and Fetch guide](https://api-docs.deepseek.com/zh-cn/guides/search/) and [pricing](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/) before running.

## Development and testing

Use Node.js 24 and npm 11.21.2. Install locked dependencies with `npm ci` (may require network access). No build step is needed. With dependencies installed, these checks need neither a key nor API access:

```bash
npm run typecheck
npm test
```

**Optional paid check:** `npm run test:live` invokes `node tests/live.ts --live`. Only run it with permission to spend. Without the flag or a nonblank `DEEPSEEK_API_KEY`, the script exits 2 with zero requests. It never uses `apiKeyFile`.

Each run attempts five fixed public searches (counts 8, 8, 8, 1, 10) and three fixed documentation URLs, sequentially. It permits only the two API POST endpoints, stops at the first failure and counts failed attempts toward the **eight-request cap**. At the listed rates, that is **at most CNY 0.04 per run**. A local assertion failure does not undo an API charge.

The script runs real plugin setup with mock host editors. It checks registration, request payloads, sources, nonempty output, structure and default search budgets. It prints case status, length and timing plus totals, not page text or credentials. Empty results can fail this check even when valid. Exit 0 means all eight passed; exit 1 indicates failure. It does not test model behavior or actual host routing, permissions, previews or continuation via `read`.

## License

[MIT](LICENSE)
