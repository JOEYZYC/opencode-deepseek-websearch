import assert from "node:assert/strict"
import fs from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { test, type TestContext } from "node:test"
import plugin from "../index.ts"
import { budget, capture, key, network, query, url } from "./helpers.ts"

type Context = Parameters<typeof plugin.setup>[0]
type Result = { url: string; title: string; content: string; time: { published?: number } }
type Entry<Input, Output> = {
  execute(input: Input, ctx: { signal: AbortSignal }): Promise<Output>
}
type Provider = Entry<{ query: string }, Result[]> & { id: string }
type Tool = Entry<{ url: unknown }, { content: string }> & { name: string; options: { namespace: string; codemode?: boolean } }

function host(t: TestContext, envKey = key, fileKey = "PRIVATE-file-key") {
  const env = process.env
  process.env = { DEEPSEEK_API_KEY: envKey }
  const read = t.mock.method(fs, "readFile", async () => {
    if (!fileKey) throw new Error("PRIVATE-path")
    return fileKey
  })
  syncBuiltinESMExports()
  t.after(() => {
    process.env = env
    read.mock.restore()
    syncBuiltinESMExports()
  })
  const providers: Provider[] = []
  const tools: Tool[] = []
  const namespaces: string[] = []
  const defaults: string[] = []
  const web = {
    add: (p: Provider) => providers.push(p),
    default: { set: (id: string) => defaults.push(id) },
  }
  const tool = {
    add: (entry: Tool) => tools.push(entry),
    namespace: ({ name }: { name: string }) => namespaces.push(name),
  }
  const signal = new AbortController().signal
  return {
    providers, tools, namespaces, defaults, read,
    setup: async (options: Record<string, unknown> = {}) => plugin.setup({
      options,
      websearch: { transform: (f: (editor: typeof web) => void) => f(web) },
      tool: { transform: (f: (editor: typeof tool) => void) => f(tool) },
    } as unknown as Context),
    search: (s = signal) => providers[0].execute({ query }, { signal: s }),
    fetch: (value: unknown = url, s = signal) => tools[0].execute({ url: value }, { signal: s }),
  }
}

test("register only deepseek search and deepseek.fetch", async t => {
  const h = host(t)
  await h.setup()
  assert.equal(plugin.id, "deepseek.web")
  assert.deepEqual(h.providers.map(p => p.id), ["deepseek"])
  assert.deepEqual(h.namespaces, ["deepseek"])
  assert.deepEqual(h.tools.map(p => `${p.options.namespace}.${p.name}`), ["deepseek.fetch"])
  assert.equal(h.tools[0].options.codemode, false)
})

test("leave configured and implicit host defaults untouched", async t => {
  const h = host(t)
  await h.setup()
  assert.deepEqual(h.defaults, [])
})

test("env wins at startup; native POST contracts and Markdown", async t => {
  const calls = network(t, () => Response.json({ results: [], content: "body", title: "Page" }))
  const h = host(t, ` ${key} `)
  await h.setup({ apiKeyFile: "PRIVATE-path" })
  process.env.DEEPSEEK_API_KEY = "PRIVATE-new"
  assert.deepEqual(await h.search(), [])
  assert.equal((await h.fetch()).content, "# Page\n\nbody")
  assert.equal(h.read.mock.callCount(), 0)
  assert.deepEqual(calls.map(c => [c.endpoint, c.body]), [
    ["https://api.deepseek.com/v1/tools/search", { query, count: 8, need_content: false }],
    ["https://api.deepseek.com/v1/tools/fetch", { url }],
  ])
  for (const c of calls) {
    assert.equal(c.method, "POST")
    assert.equal(c.headers.get("authorization"), `Bearer ${key}`)
    assert.equal(c.headers.get("content-type"), "application/json")
  }
})

test("file fallback loaded once; configured count clamped", async t => {
  const calls = network(t, () => Response.json({ results: [] }))
  const h = host(t, " ", ` ${key}\n`)
  await h.setup({ apiKeyFile: "PRIVATE-path", count: 99 })
  await h.search()
  await h.search()
  assert.equal(h.read.mock.callCount(), 1)
  assert.equal(calls.length, 2)
  for (const c of calls) {
    assert.deepEqual(c.body, { query, count: 50, need_content: false })
    assert.equal(c.headers.get("authorization"), `Bearer ${key}`)
  }
})

for (const file of [undefined, "", " "]) {
  test(`missing key: file ${JSON.stringify(file)}`, async t => {
    const safe = capture(t)
    const h = host(t, "", file)
    await assert.rejects(h.setup(file === undefined ? {} : { apiKeyFile: "PRIVATE-path" }), e => safe(e) && /DEEPSEEK_API_KEY/.test(String(e)))
    assert.deepEqual([...h.providers, ...h.tools], [])
  })
}

test("dates in milliseconds including epoch; omit invalid dates", async t => {
  const dates = ["1970-01-01T00:00:00Z", "2025-06-01T10:00:00+08:00", "bad", undefined]
  network(t, () => Response.json({ results: dates.map((date, i) => ({ url: url + i, date })) }))
  const h = host(t)
  await h.setup()
  assert.deepEqual((await h.search()).map(r => r.time), [{ published: 0 }, { published: Date.parse(dates[1]!) }, {}, {}])
})

for (const op of ["search", "fetch"] as const) {
  test(`${op} forwards caller cancellation`, async t => {
    const calls = network(t, () => Response.json({ results: [], content: "ok" }))
    const h = host(t)
    await h.setup()
    const s = AbortSignal.abort()
    await assert.rejects(op === "search" ? h.search(s) : h.fetch(url, s), { name: "AbortError" })
    assert.equal(calls.length, 0)
  })
}

test("tool validates URL independently of schema", async t => {
  const calls = network(t, () => Response.json({ content: "ok" }))
  const h = host(t)
  await h.setup()
  for (const value of [null, 1, "", "file:///x"]) await assert.rejects(h.fetch(value), /url/i)
  assert.equal(calls.length, 0)
})

test("empty body is distinct from missing body", async t => {
  network(t, () => Response.json({ title: "Page", content: "" }))
  const h = host(t)
  await h.setup()
  const { content } = await h.fetch()
  assert.match(content, /^# Page\n\n\S/)
  assert.match(content, /empty|no .*content|无.*内容/i)
})

test("legacy fetch budget does not clip title or empty-body notice", async t => {
  network(t, () => Response.json({ title: "long title with\nnewlines", content: "  " }))
  const h = host(t)
  await h.setup({ maxFetchChars: 16 })
  const { content } = await h.fetch()
  assert.equal(content, "# long title with newlines\n\nNo content.")
})

test("deduplicate matching URLs, keeping first source and order", async t => {
  network(t, () => Response.json({ results: [{ url, title: "first" }, { url, title: "second" }, { url: url + "2" }] }))
  const h = host(t)
  await h.setup()
  const hits = await h.search()
  assert.deepEqual(hits.map(r => r.url), [url, url + "2"])
  assert.equal(hits[0].title, "first")
})

test("identical snippet and summary appear once", async t => {
  network(t, () => Response.json({ results: [{ url, snippet: "same", summary: "same" }] }))
  const h = host(t)
  await h.setup()
  assert.equal((await h.search())[0].content, "same")
})

test("same nonempty summary across sources is not repeated", async t => {
  network(t, () => Response.json({ results: [url, url + "2"].map(url => ({ url, summary: "shared" })) }))
  const h = host(t)
  await h.setup()
  assert.equal((await h.search()).map(r => r.content).join("\n").match(/shared/g)?.length, 1)
})

test("preserve distinct texts and separators below the search budget", async t => {
  const results = Array.from({ length: 8 }, (_, i) => ({
    url: url + i, title: `Page ${i}`, snippet: "中".repeat(280), summary: `${i}` + "😀".repeat(1179),
  }))
  network(t, () => Response.json({ results }))
  const h = host(t)
  await h.setup()
  assert.deepEqual((await h.search()).map(r => r.content), results.map(r => `${r.snippet}\n\n${r.summary}`))
})

test("search text total at most 12000 code points with truncation notice", async t => {
  const results = Array.from({ length: 15 }, (_, i) => ({ url: url + i, title: `Page ${i}`, snippet: "short", summary: `${i}` + "😀".repeat(1198) }))
  network(t, () => Response.json({ results }))
  const h = host(t)
  await h.setup({ count: 15 })
  const hits = await h.search()
  assert.equal(hits[0].url, url + "0")
  const text = hits.map(r => r.content).join("")
  assert.ok(text.includes("😀"))
  budget(text, 12000)
})

test("fetch Markdown exactly at 30000 code points is unchanged", async t => {
  const content = "😀".repeat(29992)
  network(t, () => Response.json({ title: "Page", content }))
  const h = host(t)
  await h.setup()
  assert.ok((await h.fetch()).content === `# Page\n\n${content}`)
})

test("direct fetch returns complete Markdown with no truncation metadata or second request", async t => {
  const title = "中".repeat(30001)
  const content = "😀".repeat(30001) + "\nTAIL\n"
  const calls = network(t, () => Response.json({ title, content }))
  const h = host(t)
  await h.setup()
  const result = await h.fetch()
  assert.deepEqual(Object.keys(result), ["content"])
  assert.ok(result.content === `# ${title}\n\n${content}`)
  assert.equal(calls.length, 1)
})

test("ignored obsolete maxFetchChars cannot prevent search or fetch", async t => {
  const h = host(t)
  await h.setup({ maxFetchChars: "invalid" })
  network(t, () => Response.json({ results: [], content: "body" }))
  assert.deepEqual(await h.search(), [])
  assert.equal((await h.fetch()).content, `# ${url}\n\nbody`)
})

const ranges = {
  timeoutMs: [1, 120000], maxSnippetChars: [1, 10000], maxSummaryChars: [1, 10000],
  maxSearchChars: [1, 100000],
}

for (const [name, [min, max]] of Object.entries(ranges)) {
  test(`${name} rejects invalid settings before registration`, async t => {
    const h = host(t)
    for (const value of [null, "100", min - 1, max + 1, min + 0.5, NaN, Infinity]) {
      await assert.rejects(h.setup({ [name]: value }), new RegExp(name))
    }
    assert.deepEqual([...h.providers, ...h.tools], [])
  })
}

for (const side of [0, 1]) {
  test(`accept inclusive ${side ? "upper" : "lower"} limits`, async t => {
    const h = host(t)
    await h.setup(Object.fromEntries(Object.entries(ranges).map(([name, range]) => [name, range[side]])))
    const text = "😀".repeat(30)
    network(t, () => Response.json({ results: [{ url, snippet: text }], title: text, content: text }))
    const [hit] = await h.search()
    const page = await h.fetch()
    if (side === 0) {
      budget(hit.content, 1)
      assert.equal(page.content, `# ${text}\n\n${text}`)
    } else {
      assert.equal(hit.content, text)
      assert.equal(page.content, `# ${text}\n\n${text}`)
    }
  })
}

test("custom field limits, aggregate separators and exact exhaustion", async t => {
  const h = host(t)
  await h.setup({ maxSnippetChars: 4, maxSummaryChars: 6, maxSearchChars: 12 })
  let results = [{ url, snippet: "😀".repeat(5), summary: "中".repeat(7) }]
  network(t, () => Response.json({ results }))
  const [a, b] = (await h.search())[0].content.split("\n\n")
  budget(a, 4)
  budget(b, 6)
  results = [{ url, snippet: "abcd", summary: "123456" }, { url: url + "2", snippet: "x", summary: "" }]
  const hits = await h.search()
  assert.equal(hits[1].url, url + "2")
  budget(hits.map(hit => hit.content).join(""), 12)
})

for (const op of ["search", "fetch"] as const) {
  test(`${op} custom deadline interrupts body`, async t => {
    const h = host(t)
    await h.setup({ timeoutMs: 42 })
    t.mock.timers.enable({ apis: ["setTimeout"] })
    let active: AbortSignal | undefined
    network(t, signal => {
      if (op === "fetch") return new Response(new ReadableStream({
        start(controller) {
          active = signal
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true })
        },
      }))
      const response = Response.json({})
      response.json = response.text = () => new Promise<never>((_, reject) => {
        active = signal
        signal.addEventListener("abort", () => reject(signal.reason), { once: true })
      })
      return response
    })
    const result = op === "search" ? h.search() : h.fetch()
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(active)
    t.mock.timers.tick(41)
    assert.equal(active.aborted, false)
    t.mock.timers.tick(1)
    assert.ok(active.aborted)
    await assert.rejects(result, /timeout|timed out/i)
  })
}
