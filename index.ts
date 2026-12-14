import { readFile } from "node:fs/promises"
import { Plugin } from "@opencode/plugin"
import { clampCount, clip, fetchPage, limits, search, type Limits, type SearchHit } from "./deepseek.ts"

interface Options extends Partial<Limits> {
  /** Absolute path to a file containing the DeepSeek API key. */
  apiKeyFile?: string
  /** Number of search results to request, 1-50. Default: 8. */
  count?: number
}

async function loadKey(options: Options): Promise<string | undefined> {
  const fromEnv = process.env.DEEPSEEK_API_KEY?.trim()
  if (fromEnv) return fromEnv
  if (typeof options.apiKeyFile !== "string" || !options.apiKeyFile) return undefined
  try {
    const key = (await readFile(options.apiKeyFile, "utf8")).trim()
    return key || undefined
  } catch {
    return undefined
  }
}

function published(date: string | null) {
  if (!date) return {}
  const value = Date.parse(date)
  return Number.isFinite(value) ? { published: value } : {}
}

function formatHits(hits: SearchHit[], remaining: number) {
  let last: { content: string } | undefined
  return hits.map(hit => {
    const text = [hit.snippet, hit.summary].filter(Boolean).join("\n\n")
    // If the previous hit used the exact budget, mark overflow there without dropping links.
    if (text && !remaining && last) {
      last.content = [...last.content].slice(0, -1).join("") + "…"
      last = undefined
    }
    const content = remaining ? clip(text, remaining) : ""
    remaining -= [...content].length
    const result = { url: hit.url, title: hit.title, content, time: published(hit.date) }
    if (content) last = result
    return result
  })
}

export default Plugin.define({
  id: "deepseek.web",
  async setup(ctx) {
    const options = (ctx.options ?? {}) as Options
    const config = limits(options)
    const count = clampCount(options.count)
    const key = await loadKey(options)
    if (!key) {
      throw new Error("[deepseek.web] set DEEPSEEK_API_KEY or plugins[].options.apiKeyFile")
    }

    await ctx.websearch.transform((editor) => {
      editor.add({
        id: "deepseek",
        name: "DeepSeek Search",
        execute: async ({ query }, { signal }) => {
          const hits = await search(key, query, count, signal, config)
          return formatHits(hits, config.maxSearchChars)
        },
      })
    })

    await ctx.tool.transform((editor) => {
      editor.namespace({ name: "deepseek", description: "DeepSeek web search and page fetch" })
      editor.add({
        name: "fetch",
        description:
          "Fetch a web page through DeepSeek and return length-limited Markdown. Use for reading articles, docs or pages found by web search.",
        input: {
          type: "object",
          properties: {
            url: { type: "string", description: "HTTP or HTTPS URL to fetch" },
          },
          required: ["url"],
          additionalProperties: false,
        },
        options: { namespace: "deepseek" },
        execute: async (input, context) => {
          const url = (input as { url?: unknown } | null)?.url
          const page = await fetchPage(key, url, context.signal, config)
          const empty = !page.content.trim()
          const notice = "No content."
          // Reserve '# ', two newlines, and either the empty notice or a truncation marker.
          const titleLimit = config.maxFetchChars - 4 - (empty ? notice.length : 1)
          const title = clip(page.title.replace(/[\r\n]+/g, " "), titleLimit)
          const heading = `# ${title}\n\n`
          const body = empty ? notice : clip(page.content, config.maxFetchChars - [...heading].length)
          return { content: heading + body }
        },
      })
    })
  },
})
