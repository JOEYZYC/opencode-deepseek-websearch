// Node 24: node tests/live.ts --live (requires DEEPSEEK_API_KEY; up to 8 billable POSTs).
import { isDeepStrictEqual } from "node:util"
import plugin from "../index.ts"
import { readFetchBytes } from "../deepseek.ts"

const cases = [
  { query: "中国国家博物馆 开放时间", count: 8 },
  { query: "NASA James Webb Space Telescope science", count: 8 },
  { query: "MDN JavaScript Promise.all 中文文档", count: 8 },
  { query: "Node.js AbortSignal.timeout documentation", count: 1 },
  { query: "TypeScript handbook narrowing type guards", count: 10 },
  { url: "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Promise/all" },
  { url: "https://www.typescriptlang.org/docs/handbook/2/narrowing.html" },
  { url: "https://docs.python.org/3/tutorial/introduction.html" },
] as const

type Context = Parameters<typeof plugin.setup>[0]
type Hit = { url: string; title: string; content: string; time: { published?: number } }
type Entry<Input, Output> = { execute(input: Input, ctx: { signal: AbortSignal }): Promise<Output> }
type Provider = Entry<{ query: string }, Hit[]> & { id: string }
type Tool = Entry<{ url: string }, { content: string }> & { options: { namespace: string; codemode?: boolean }; name: string }

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("check failed")
}

async function setup(count: number) {
  const providers: Provider[] = []
  const tools: Tool[] = []
  const namespaces: string[] = []
  const web = { add: (p: Provider) => providers.push(p), default: { set() {} } }
  const tool = {
    add: (t: Tool) => tools.push(t),
    namespace: ({ name }: { name: string }) => namespaces.push(name),
  }
  await plugin.setup({
    options: { count },
    websearch: { transform: (f: (editor: typeof web) => void) => f(web) },
    tool: { transform: (f: (editor: typeof tool) => void) => f(tool) },
  } as unknown as Context)
  check(providers.length === 1 && providers[0].id === "deepseek")
  check(namespaces.length === 1 && namespaces[0] === "deepseek")
  check(tools.length === 1 && tools[0].options.namespace === "deepseek" && tools[0].name === "fetch")
  check(tools[0].options.codemode === false)
  return { provider: providers[0], tool: tools[0] }
}

function searchText(hits: Hit[], count: number, sources: Set<string>) {
  check(Array.isArray(hits) && hits.length > 0 && hits.length <= count)
  const seen = new Set<string>()
  for (const hit of hits) {
    check(sources.has(hit.url) && !seen.has(hit.url) && /^https?:$/.test(new URL(hit.url).protocol))
    seen.add(hit.url)
    check(typeof hit.title === "string" && hit.title.trim() && typeof hit.content === "string" && hit.content.isWellFormed())
    check(hit.time && typeof hit.time === "object" && !Array.isArray(hit.time))
    check(hit.time.published === undefined || Number.isFinite(hit.time.published))
  }
  return hits.map(hit => hit.content).join("")
}

async function run() {
  const send = globalThis.fetch
  let requests = 0, passed = 0, failed = 0
  const start = performance.now()
  try {
    for (const [index, item] of cases.entries()) {
      const op = "query" in item ? "search" : "fetch"
      const expected = "query" in item ? { ...item, need_content: false } : item
      const began = performance.now()
      const sources = new Set<string>()
      let page = "", status = 0, chars = 0, calls = 0
      globalThis.fetch = async (endpoint, init) => {
        check(++calls === 1 && requests < 8 && endpoint === `https://api.deepseek.com/v1/tools/${op}`)
        check(init?.method === "POST" && typeof init.body === "string" && isDeepStrictEqual(JSON.parse(init.body), expected))
        requests++
        const response = await send(endpoint, { ...init, redirect: "error" })
        status = response.status
        if (!response.ok) return response
        if (op === "fetch") {
          // Bound the original stream before comparing and replaying the same bytes.
          check(init.signal)
          const bytes = await readFetchBytes(response, init.signal)
          const raw = JSON.parse(new TextDecoder().decode(bytes))
          check(typeof raw?.content === "string" && raw.content.trim())
          page = raw.content.toWellFormed()
          return new Response(bytes, response)
        }
        const json = response.json.bind(response)
        response.json = async () => {
          const raw = await json()
          check(raw && !raw.error && Array.isArray(raw.results))
          for (const hit of raw.results) if (typeof hit?.url === "string") sources.add(hit.url)
          return raw
        }
        return response
      }
      let ok = false
      try {
        const { provider, tool } = await setup("query" in item ? item.count : 8)
        const ctx = { signal: AbortSignal.timeout(45_000) }
        let text: string
        if ("query" in item) {
          const hits = await provider.execute({ query: item.query }, ctx)
          text = searchText(hits, item.count, sources)
        } else {
          text = (await tool.execute(item, ctx)).content
          const split = text.indexOf("\n\n")
          check(split > 2 && text.startsWith("# ") && text.slice(2, split).trim() && !text.slice(0, split).includes("\n"))
          check(page && text.slice(split + 2) === page)
        }
        for (const _ of text) chars++
        check(calls === 1 && text.trim() && text.isWellFormed() && (op !== "search" || chars <= 12000))
        passed++
        ok = true
      } catch {
        // Fail closed, including HTTP errors, timeouts and unexpected error envelopes.
        failed++
      }
      console.log(JSON.stringify({ case: index + 1, op, ok, status, chars, ms: Math.round(performance.now() - began) }))
      if (!ok) break
    }
  } finally {
    globalThis.fetch = send
    console.log(JSON.stringify({ passed, failed, skipped: cases.length - passed - failed, requests, ms: Math.round(performance.now() - start) }))
    if (passed !== 8 || requests !== 8) process.exitCode = 1
  }
}

if (import.meta.main) {
  if (process.argv.length !== 3 || process.argv[2] !== "--live" || !process.env.DEEPSEEK_API_KEY?.trim()) {
    console.log("Live checks disabled; requests=0")
    process.exitCode = 2
  } else {
    await run().catch(() => { process.exitCode = 1 })
  }
}
