// Following a chat turn, and picking it up again where it stopped.
//
// The backend runs a turn on its own, whoever is watching it (jarvis-backend app/core/run_events.py). Starting a turn
// (POST /chat/runs, /chat/runs/resume, /chat/runs/resume_clarify) only answers 202; every way of seeing a turn is the
// same request, GET /chat/stream/{thread_id}:
//   - after sending: from `after` in the 202 answer (a resumed turn starts with the part this tab already shows);
//   - after a reload (F5): from the start, which replays the turn so far and then goes on live;
//   - after a dropped connection: from the `id:` of the last event read, so nothing is shown twice.
// Pure functions and a loop over injected I/O, so they can be tested without a browser or a server.

import type { StreamEvent } from "@/types/chat"

export type SseLine = { kind: "id"; id: string } | { kind: "event"; event: StreamEvent } | null

// One line of an SSE response: an event's id, its data, or nothing we use (a `: ping` heartbeat, a blank line).
export function parseSSELine(line: string): SseLine {
  if (line.startsWith("id: ")) return { kind: "id", id: line.slice(4) }
  if (!line.startsWith("data: ")) return null
  try {
    return { kind: "event", event: JSON.parse(line.slice(6)) as StreamEvent }
  } catch {
    return null
  }
}

export function watchPath(threadId: string, after?: string | null): string {
  const base = `/api/v1/chat/stream/${encodeURIComponent(threadId)}`
  return after ? `${base}?after=${encodeURIComponent(after)}` : base
}

// What reading one response got to: whether the turn ended (`done`), and the id of the last event read.
export type ReadResult = { ended: boolean; lastEventId: string | null }

// done: the turn ended and every event was read. none: the backend has no turn to show (it ended long enough ago that
// only the saved messages remain). lost: it could not be followed to its end.
export type FollowOutcome = "done" | "none" | "lost"

export const FOLLOW = {
  maxFailures: 5, // reconnects in a row that read nothing new before giving up
  baseDelayMs: 500,
  capDelayMs: 5_000,
} as const

export async function followRun(opts: {
  // GET the turn's events after `after` (null: from the start). Null when there was no answer at all.
  open: (after: string | null) => Promise<Response | null>
  // Read one response to its end, never throwing (a cut connection is just an end without `done`).
  read: (body: ReadableStream<Uint8Array>) => Promise<ReadResult>
  after?: string | null
  sleep?: (ms: number) => Promise<void>
}): Promise<FollowOutcome> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  let after = opts.after ?? null
  let failures = 0
  for (;;) {
    const res = await opts.open(after)
    if (res?.status === 204) return "none"
    // 401/403/404: asking again will not help. (503/429/502/504 were already retried by apiFetch.)
    if (res && !res.ok && res.status >= 400 && res.status < 500 && res.status !== 429) return "lost"
    if (res?.ok && res.body) {
      const { ended, lastEventId } = await opts.read(res.body)
      if (ended) return "done"
      if (lastEventId && lastEventId !== after) {
        after = lastEventId
        failures = 0 // it was moving: a dropped connection, not a dead turn
      } else {
        failures++
      }
    } else {
      failures++
    }
    if (failures > FOLLOW.maxFailures) return "lost"
    await sleep(Math.min(FOLLOW.capDelayMs, FOLLOW.baseDelayMs * 2 ** Math.max(failures - 1, 0)))
  }
}
