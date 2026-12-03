// Following a turn: SSE lines, the watch URL, and reconnecting where the last response stopped.
import { test } from "node:test"
import assert from "node:assert/strict"
import { followRun, parseSSELine, watchPath, FOLLOW, type ReadResult } from "@/lib/run-stream"

const body = () => new ReadableStream<Uint8Array>()
const ok = () => new Response(body(), { status: 200 })
const noSleep = async () => {}

test("an SSE line is an id, an event, or nothing we use", () => {
  assert.deepEqual(parseSSELine("id: r1:7"), { kind: "id", id: "r1:7" })
  assert.deepEqual(parseSSELine('data: {"type": "done"}'), { kind: "event", event: { type: "done" } })
  assert.equal(parseSSELine(": ping"), null)
  assert.equal(parseSSELine(""), null)
  assert.equal(parseSSELine("data: {not json"), null)
})

test("the watch URL carries where to pick up from", () => {
  assert.equal(watchPath("t1"), "/api/v1/chat/stream/t1")
  assert.equal(watchPath("t1", null), "/api/v1/chat/stream/t1")
  assert.equal(watchPath("t1", "r1:12"), "/api/v1/chat/stream/t1?after=r1%3A12")
})

test("a turn read to its end is done after one request", async () => {
  const asked: (string | null)[] = []
  const outcome = await followRun({
    after: "r1:3",
    open: async (after) => (asked.push(after), ok()),
    read: async () => ({ ended: true, lastEventId: "r1:9" }),
    sleep: noSleep,
  })
  assert.equal(outcome, "done")
  assert.deepEqual(asked, ["r1:3"])
})

test("a cut connection picks up after the last event read", async () => {
  const asked: (string | null)[] = []
  const reads: ReadResult[] = [{ ended: false, lastEventId: "r1:5" }, { ended: true, lastEventId: "r1:8" }]
  const outcome = await followRun({
    open: async (after) => (asked.push(after), ok()),
    read: async () => reads.shift()!,
    sleep: noSleep,
  })
  assert.equal(outcome, "done")
  assert.deepEqual(asked, [null, "r1:5"])
})

test("no turn to show is not an error", async () => {
  const outcome = await followRun({
    open: async () => new Response(null, { status: 204 }),
    read: async () => assert.fail("nothing to read"),
    sleep: noSleep,
  })
  assert.equal(outcome, "none")
})

test("a refusal that asking again will not change ends at once", async () => {
  let calls = 0
  const outcome = await followRun({
    open: async () => (calls++, new Response("{}", { status: 404 })),
    read: async () => assert.fail("nothing to read"),
    sleep: noSleep,
  })
  assert.equal(outcome, "lost")
  assert.equal(calls, 1)
})

test("a turn that never moves again is given up on", async () => {
  let calls = 0
  const outcome = await followRun({
    open: async () => (calls++, null), // no answer at all
    read: async () => assert.fail("nothing to read"),
    sleep: noSleep,
  })
  assert.equal(outcome, "lost")
  assert.equal(calls, FOLLOW.maxFailures + 1)
})

test("progress resets the count of failed reconnects", async () => {
  let n = 0
  // Every response is cut after one new event; the turn ends on the 10th, more than maxFailures responses.
  const outcome = await followRun({
    open: async () => ok(),
    read: async () => (++n === 10 ? { ended: true, lastEventId: `r1:${n}` } : { ended: false, lastEventId: `r1:${n}` }),
    sleep: noSleep,
  })
  assert.equal(outcome, "done")
  assert.equal(n, 10)
})
