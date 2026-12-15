import assert from "node:assert/strict"
import { getEventListeners } from "node:events"
import { test } from "node:test"
import { setImmediate } from "node:timers/promises"
import { clampCount, fetchPage, search } from "../deepseek.ts"
import { budget, capture, key, network, query, url } from "./helpers.ts"

test("count defaults, truncates and clamps", () => {
  for (const value of [undefined, null, "5", NaN, Infinity, -Infinity]) assert.equal(clampCount(value), 8)
  assert.deepEqual([-9, 0, 1, 3.9, 50, 51].map(clampCount), [1, 1, 1, 3, 50, 50])
})

for (const value of ["中", "😀".repeat(128)]) {
  test(`trim and send ${[...value].length} query code points`, async t => {
    const calls = network(t, () => Response.json({ results: [] }))
    assert.deepEqual(await search(key, ` ${value}\n`, 8), [])
    assert.deepEqual(calls.map(c => c.body), [{ query: value, count: 8, need_content: false }])
  })
}

for (const value of ["", " \t", "😀".repeat(129), null, 42, {}]) {
  test(`reject query ${typeof value === "string" ? [...value].length : JSON.stringify(value)} before POST`, async t => {
    const calls = network(t, () => Response.json({ results: [] }))
    await assert.rejects(search(key, value as string, 8), /query/i)
    assert.equal(calls.length, 0)
  })
}

const longest = url.padEnd(8192, "x")
for (const [i, value] of ["", " ", "/doc", "ftp://site.test", "https://", "https:///doc", "https://@site.test", "https://user:p@site.test", longest + "x", null, 42].entries()) {
  test(`invalid URL #${i} never sent`, async t => {
    const calls = network(t, () => Response.json({ content: "ok" }))
    await assert.rejects(fetchPage(key, value as string), /url/i)
    assert.equal(calls.length, 0)
  })
}

test("preserve 8192-character URL including @ path and signature", async t => {
  const calls = network(t, () => Response.json({ content: "body" }))
  assert.deepEqual(await fetchPage(key, longest), { title: longest, content: "body" })
  assert.deepEqual(calls.map(c => c.body), [{ url: longest }])
})

test("URL length counts code points before encoding; reject invalid authority and Unicode", async t => {
  const calls = network(t, () => Response.json({ content: "body" }))
  const value = url + "😀".repeat(8192 - url.length)
  await fetchPage(key, value)
  for (const bad of [value + "😀", "https://:@site.test", "http://\\site.test", "http://site.test/\ud800", "https://site.test/\n"]) {
    await assert.rejects(fetchPage(key, bad), /url/i)
  }
  assert.deepEqual(calls.map(c => c.body), [{ url: value }])
})

test("retain usable hits only; optional fields are never stringified", async t => {
  network(t, () => Response.json({ results: [null, {}, { url: "javascript:void(0)" }, { url, title: {}, snippet: {}, summary: [], date: 1 }] }))
  assert.deepEqual(await search(key, query, 8), [{ url, title: url, snippet: "", summary: "", date: null }])
})

for (const [field, limit] of [["snippet", 300], ["summary", 1200]] as const) {
  for (const extra of [0, 1]) {
    test(`${field} ${limit + extra} code points`, async t => {
      const text = "中" + "😀".repeat(limit - 1 + extra)
      network(t, () => Response.json({ results: [{ url, [field]: text }] }))
      const value = (await search(key, query, 8))[0][field]
      if (extra) budget(value, limit)
      else assert.equal(value, text)
    })
  }
}

for (const op of ["search", "fetch"] as const) {
  const run = (signal?: AbortSignal) => op === "search" ? search(key, query, 8, signal) : fetchPage(key, url, signal)
  const valid = op === "search" ? { results: [] } : { content: "body" }
  const invalid = op === "search" ? [{ results: {} }, { results: [{}, { url: "bad" }] }] : [{ content: null }, { content: {} }]
  for (const [i, body] of [null, {}, [], ...invalid, { ...valid, error: { message: "PRIVATE-body" } }].entries()) {
    test(`${op} rejects bad protocol #${i}`, async t => {
      const safe = capture(t)
      const calls = network(t, () => Response.json(body))
      await assert.rejects(run(), e => safe(e) && /protocol|invalid|unexpected|response/i.test(String(e)))
      assert.equal(calls.length, 1)
    })
  }

  for (const status of [400, 401, 402, 403, 404, 408, 413, 429, 500, 503, 504, 418]) {
    test(`${op} HTTP ${status} sanitized without retry`, async t => {
      const safe = capture(t)
      const calls = network(t, () => new Response(`PRIVATE-body ${url} ${query} ${key}`, { status }))
      await assert.rejects(run(), e => safe(e) && String(e).includes(String(status)) && String(e).toLowerCase().includes(op))
      assert.equal(calls.length, 1)
    })
  }

  for (const kind of ["network", "JSON"]) {
    test(`${op} sanitized ${kind} error`, async t => {
      const safe = capture(t)
      const calls = network(t, () => {
        if (kind === "network") throw new TypeError(`PRIVATE-network ${url}`, { cause: key })
        return new Response("PRIVATE-json")
      })
      await assert.rejects(run(), e => safe(e) && new RegExp(kind, "i").test(String(e)))
      assert.equal(calls.length, 1)
    })
  }

  test(`${op} pre-aborted skips POST`, async t => {
    const safe = capture(t)
    const calls = network(t, () => Response.json(valid))
    await assert.rejects(run(AbortSignal.abort("PRIVATE-reason")), e => safe(e) && e instanceof Error && e.name === "AbortError")
    assert.equal(calls.length, 0)
  })

  test(`${op} interrupted body is a sanitized network failure, not malformed JSON`, async t => {
    const safe = capture(t)
    const calls = network(t, () => new Response(new ReadableStream({
      start(controller) { controller.error(new TypeError("PRIVATE-stream")) },
    })))
    await assert.rejects(run(), e => safe(e) && /network/i.test(String(e)))
    assert.equal(calls.length, 1)
  })

  for (const phase of ["headers", "body"]) {
    for (const first of ["caller", "timeout"]) {
      test(`${op} ${phase}: ${first} wins and releases listeners`, async t => {
        const safe = capture(t)
        t.mock.timers.enable({ apis: ["setTimeout"] })
        const caller = new AbortController()
        let active: AbortSignal | undefined
        let cancelled = false
        let stream: ReadableStream<Uint8Array> | undefined
        const calls = network(t, signal => {
          if (op === "fetch" && phase === "body") {
            stream = new ReadableStream({
              pull() { active = signal },
              cancel() { cancelled = true },
            })
            return new Response(stream)
          }
          const pending = new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true })
          })
          if (phase === "headers") {
            active = signal
            return pending
          }
          const response = Response.json(valid)
          response.json = response.text = () => {
            active = signal
            return pending
          }
          return response
        })
        const result = run(caller.signal).catch((e: unknown) => e)
        await setImmediate()
        assert.ok(active)
        t.mock.timers.tick(29_999)
        assert.equal(active.aborted, false)
        if (first === "caller") caller.abort(new Error("PRIVATE-reason"))
        t.mock.timers.tick(1)
        assert.ok(active.aborted)
        if (first === "timeout") caller.abort(new Error("PRIVATE-late"))
        if (stream) {
          await setImmediate()
          assert.ok(cancelled, "abort must cancel a pending stream read")
        }
        const error = await result
        if (stream) {
          assert.equal(stream.locked, false)
          assert.equal(getEventListeners(active, "abort").length, 0)
        }
        safe(error)
        assert.ok(error instanceof Error)
        if (first === "caller") assert.equal(error.name, "AbortError")
        else assert.match(String(error), /timeout|timed out/i)
        assert.equal(calls.length, 1)
        assert.equal(getEventListeners(caller.signal, "abort").length, 0)
      })
    }
  }

  for (const status of [500, 200]) {
    const scenario = status === 500 ? "HTTP 500" : "late HTTP 200 after cancellation"
    test(`${op} cancels the unread body exactly once on ${scenario}`, async t => {
      const caller = new AbortController()
      const response = Response.json(valid, { status })
      const cancel = t.mock.method(response.body!, "cancel")
      const pending = Promise.withResolvers<Response>()
      const calls = network(t, () => pending.promise)
      const result = run(caller.signal)
      assert.equal(calls.length, 1)
      if (status === 200) caller.abort()
      pending.resolve(response)
      if (status === 200) await assert.rejects(result, { name: "AbortError" })
      else await assert.rejects(result, /HTTP 500/)
      assert.equal(cancel.mock.callCount(), 1)
      assert.equal(calls.length, 1)
    })
  }

  for (const status of [200, 500]) {
    test(`${op} cleans up after HTTP ${status}`, async t => {
      t.mock.timers.enable({ apis: ["setTimeout"] })
      const caller = new AbortController()
      let used: AbortSignal | undefined
      network(t, signal => {
        used = signal
        return Response.json(valid, { status })
      })
      if (status === 200) await run(caller.signal)
      else await assert.rejects(run(caller.signal))
      assert.equal(getEventListeners(caller.signal, "abort").length, 0)
      t.mock.timers.tick(30_001)
      assert.equal(used?.aborted, false)
    })
  }
}

const maxBytes = 5 * 1024 * 1024

test("fetch accepts exactly 5 MiB JSON with split UTF-8 and tiny chunks", async t => {
  const content = "😀" + "x".repeat(maxBytes - Buffer.byteLength(JSON.stringify({ content: "😀" })))
  const bytes = Buffer.from(JSON.stringify({ content }))
  let pos = 0
  const stream = new ReadableStream({
    pull(controller) {
      const end = pos < 8192 ? pos + 1 : bytes.length
      controller.enqueue(bytes.subarray(pos, end))
      pos = end
      if (pos === bytes.length) controller.close()
    },
  })
  network(t, () => new Response(stream, { headers: { "Content-Length": String(maxBytes) } }))
  assert.ok((await fetchPage(key, url)).content === content)
  assert.equal(stream.locked, false)
})

for (const [kind, headers] of [
  ["missing", {}], ["understated", { "Content-Length": "1" }],
  ["decoded", { "Content-Encoding": "gzip", "Content-Length": "1000" }],
] as const) {
  test(`fetch rejects actual 5 MiB + 1 before JSON parsing (${kind})`, async t => {
    const safe = capture(t)
    let cancelled = false
    let reads = 0
    const stream = new ReadableStream({
      pull(controller) {
        if (++reads > 2) return controller.error(new Error("PRIVATE-overread"))
        controller.enqueue(new Uint8Array(reads === 1 ? maxBytes : 1))
      },
      cancel() { cancelled = true; throw new Error("PRIVATE-cleanup") },
    }, { highWaterMark: 0 })
    const calls = network(t, () => new Response(stream, { headers }))
    await assert.rejects(fetchPage(key, url), e => safe(e) && /5 MiB/.test(String(e)))
    assert.equal(calls.length, 1)
    assert.equal(reads, 2)
    assert.ok(cancelled)
    assert.equal(stream.locked, false)
  })
}

test("fetch rejects oversized identity length before reading and cancels body", async t => {
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) { controller.error(new Error("unexpected read")) },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 })
  network(t, () => new Response(stream, { headers: { "Content-Length": String(maxBytes + 1) } }))
  await assert.rejects(fetchPage(key, url), /5 MiB/)
  assert.ok(cancelled)
  assert.equal(stream.locked, false)
})

test("fetch ignores encoded length when decoded JSON fits", async t => {
  network(t, () => Response.json({ content: "ok" }, {
    headers: { "Content-Encoding": "gzip", "Content-Length": String(maxBytes + 1) },
  }))
  assert.equal((await fetchPage(key, url)).content, "ok")
})

test("fetch distinguishes stream SyntaxError from malformed JSON", async t => {
  const safe = capture(t)
  const stream = new ReadableStream({ start(controller) { controller.error(new SyntaxError("PRIVATE-stream")) } })
  network(t, () => new Response(stream))
  await assert.rejects(fetchPage(key, url), e => safe(e) && /network/i.test(String(e)))
  assert.equal(stream.locked, false)
})
