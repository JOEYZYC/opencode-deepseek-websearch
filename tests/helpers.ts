import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { inspect } from "node:util"

export const key = "PRIVATE-key"
export const query = "PRIVATE-query"
export const url = "https://example.org/@doc?sig=PRIVATE-sign%2B1&n=2"
export const marker = /truncat|截断|省略|…|\.\.\./i

export function network(t: TestContext, reply: (signal: AbortSignal) => Response | Promise<Response>) {
  const calls: { endpoint: string; body: unknown; headers: Headers; method?: string }[] = []
  t.mock.method(globalThis, "fetch", async (endpoint: string, init: RequestInit) => {
    calls.push({ endpoint, body: JSON.parse(String(init.body)), headers: new Headers(init.headers), method: init.method })
    return reply(init.signal ?? new AbortController().signal)
  })
  return calls
}

export function capture(t: TestContext) {
  const logs: unknown[] = []
  for (const method of ["log", "warn", "error", "info", "debug"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => logs.push(args))
  }
  return (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.doesNotMatch([error.message, error.stack, inspect(error, { depth: null }), JSON.stringify(error), inspect(logs, { depth: null })].join("\n"), /PRIVATE-|Bearer |example\.org|authorization/i)
    assert.equal(error.cause, undefined)
    return true
  }
}

export function budget(value: string, limit: number) {
  assert.ok(value.isWellFormed())
  assert.ok([...value].length <= limit)
  assert.match(value, marker)
}
