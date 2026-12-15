const BASE_URL = "https://api.deepseek.com"

export interface Limits {
  timeoutMs: number
  maxSnippetChars: number
  maxSummaryChars: number
  maxSearchChars: number
}

export function limits(options: Partial<Limits> = {}): Limits {
  function integer(name: keyof Limits, fallback: number, max: number) {
    const value = options[name]
    if (value === undefined) return fallback
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new Error(`[deepseek.web] ${name} must be an integer from 1 to ${max}`)
    }
    return value
  }
  return {
    timeoutMs: integer("timeoutMs", 30_000, 120_000),
    maxSnippetChars: integer("maxSnippetChars", 300, 10_000),
    maxSummaryChars: integer("maxSummaryChars", 1200, 10_000),
    maxSearchChars: integer("maxSearchChars", 12_000, 100_000),
  }
}

export interface SearchHit {
  url: string
  title: string
  snippet: string
  summary: string
  date: string | null
}

type Operation = "search" | "fetch"

function httpHint(op: Operation, status: number) {
  switch (status) {
    case 400: return "check the request parameters"
    case 401: return "check API authentication"
    case 402: return "check account balance"
    case 403: return op === "fetch" ? "access denied by policy" : "access forbidden"
    case 404: return op === "fetch" ? "no usable page content" : "not found"
    case 408: return "request timed out"
    case 413: return "request too large"
    case 429: return "rate limited; try later"
    case 504: return "gateway timed out"
    default: return status >= 500 ? "service failure; try later" : "request failed"
  }
}

const maxFetchBytes = 5 * 1024 * 1024
class FetchTooLarge extends Error {}

// Count decoded JSON bytes, not the compressed transfer size or rendered Markdown.
export async function readFetchBytes(response: Response, signal: AbortSignal) {
  const encoding = response.headers.get("content-encoding")?.toLowerCase()
  const length = response.headers.get("content-length")
  if ((!encoding || encoding === "identity") && length && /^\d+$/.test(length) && Number(length) > maxFetchBytes) {
    void response.body?.cancel().catch(() => {})
    throw new FetchTooLarge()
  }
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal.addEventListener("abort", cancel, { once: true })
  try {
    // Grow one buffer geometrically instead of retaining a list of arbitrary chunks.
    let bytes = new Uint8Array(0)
    let size = 0
    if (signal.aborted) cancel()
    while (true) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return bytes.subarray(0, size)
      const next = size + value.byteLength
      if (next > maxFetchBytes) {
        cancel()
        throw new FetchTooLarge()
      }
      if (next > bytes.length) {
        const grown = new Uint8Array(Math.min(maxFetchBytes, Math.max(4096, next, bytes.length * 2)))
        grown.set(bytes)
        bytes = grown
      }
      bytes.set(value, size)
      size = next
    }
  } catch (error) {
    if (error instanceof FetchTooLarge || signal.aborted) throw error
    throw new Error("Failed to read Fetch response stream")
  } finally {
    signal.removeEventListener("abort", cancel)
    reader.releaseLock()
  }
}

async function call(key: string, op: Operation, body: unknown, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  if (signal?.aborted) throw new DOMException(`DeepSeek ${op} cancelled`, "AbortError")
  signal?.addEventListener("abort", cancel, { once: true })
  const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), timeoutMs)
  function checkAbort() {
    if (!controller.signal.aborted) return
    if (controller.signal.reason.name === "TimeoutError") {
      throw new DOMException(`DeepSeek ${op} timed out`, "TimeoutError")
    }
    throw new DOMException(`DeepSeek ${op} cancelled`, "AbortError")
  }

  try {
    let response: Response
    try {
      response = await fetch(`${BASE_URL}/v1/tools/${op}`, {
        method: "POST",
        redirect: "error",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch {
      checkAbort()
      throw new Error(`DeepSeek ${op}: network failure`)
    }
    if (controller.signal.aborted || !response.ok) {
      void response.body?.cancel().catch(() => {})
      checkAbort()
      throw new Error(`DeepSeek ${op}: HTTP ${response.status}: ${httpHint(op, response.status)}`)
    }
    let data: unknown
    try {
      data = op === "fetch"
        ? JSON.parse(new TextDecoder().decode(await readFetchBytes(response, controller.signal)))
        : await response.json()
    } catch (error) {
      checkAbort()
      if (error instanceof FetchTooLarge) throw new Error("DeepSeek fetch: JSON response exceeds 5 MiB")
      const failure = error instanceof SyntaxError ? "invalid JSON response" : "network failure reading response"
      throw new Error(`DeepSeek ${op}: ${failure}`)
    }
    checkAbort()
    return data
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", cancel)
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

function validUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 16384 || [...value].length > 8192 ||
      !value.isWellFormed() || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return false
  const authority = /^https?:\/\/([^/?#]+)/i.exec(value)?.[1]
  if (!authority || authority.includes("@")) return false
  try {
    return !!new URL(value).hostname
  } catch {
    return false
  }
}

function text(value: unknown) {
  return typeof value === "string" ? value.toWellFormed() : ""
}

// Only iterate through the needed prefix, even for very large page bodies.
export function clip(value: string, max: number) {
  const prefix: string[] = []
  for (const point of value) {
    if (prefix.length === max) return prefix.slice(0, -1).join("") + "…"
    prefix.push(point)
  }
  return value
}

export function clampCount(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 8
  return Math.min(50, Math.max(1, Math.trunc(value)))
}

export async function search(
  key: string,
  query: string,
  count: number,
  signal?: AbortSignal,
  config = limits(),
): Promise<SearchHit[]> {
  const q = typeof query === "string" ? query.trim() : ""
  if (!q || q.length > 256 || [...q].length > 128 || !q.isWellFormed()) {
    throw new Error("DeepSeek search: query must contain 1–128 Unicode code points")
  }
  const size = clampCount(count)
  const data = await call(key, "search", { query: q, count: size, need_content: false }, config.timeoutMs, signal)
  if (!object(data) || data.error != null || !Array.isArray(data.results)) {
    throw new Error("DeepSeek search: invalid response")
  }
  const hits: SearchHit[] = []
  const urls = new Set<string>()
  const summaries = new Set<string>()
  for (const item of data.results) {
    if (!object(item) || !validUrl(item.url) || urls.has(item.url)) continue
    urls.add(item.url)
    const snippet = text(item.snippet).trim()
    const summary = text(item.summary).trim()
    const repeated = summaries.has(summary)
    if (summary) summaries.add(summary)
    hits.push({
      url: item.url,
      title: text(item.title).trim() || item.url,
      snippet: snippet === summary ? "" : clip(snippet, config.maxSnippetChars),
      summary: repeated ? "" : clip(summary, config.maxSummaryChars),
      date: typeof item.date === "string" ? item.date : null,
    })
    if (hits.length === size) break
  }
  if (data.results.length && !hits.length) throw new Error("DeepSeek search: no usable results in response")
  return hits
}

export async function fetchPage(key: string, url: unknown, signal?: AbortSignal, config = limits()) {
  if (!validUrl(url)) throw new Error("DeepSeek fetch: expected an absolute HTTP(S) URL without credentials (max 8192 characters)")
  const data = await call(key, "fetch", { url }, config.timeoutMs, signal)
  if (!object(data) || data.error != null || typeof data.content !== "string") {
    throw new Error("DeepSeek fetch: invalid response")
  }
  return { title: text(data.title).trim() || url, content: text(data.content) }
}
