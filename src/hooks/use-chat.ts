"use client"

import { useState, useCallback, useEffect, useRef } from "react"
import { useSession } from "next-auth/react"
import { apiFetch } from "@/lib/api-client"
import { canResendChat } from "@/lib/api-resilience"
import { applyFlowNode, settleFlowSteps } from "@/lib/flow-steps"
import { followRun, parseSSELine, watchPath, type FollowOutcome, type ReadResult } from "@/lib/run-stream"
import { Message, MessagePart, ThinkingEffort, ToolCall, Model, PendingHitl, PendingClarify } from "@/types/chat"

// ── Module-level per-thread storage (persists across conversation switches) ──
const _msgs = new Map<string, Message[]>()
const _loading = new Map<string, boolean>()
const _hitl = new Map<string, PendingHitl | null>()
const _clarify = new Map<string, PendingClarify | null>()
const _interrupted = new Map<string, boolean>()
// Set when the user explicitly clicked Stop (as opposed to _interrupted,
// which reflects a network/reload-triggered cutoff detected on reload) —
// live-session only, not persisted, so it's not touched by loadHistory.
const _stopped = new Map<string, boolean>()
// Current-context-size gauge per thread, updated live from the
// context_tokens SSE event — falls back to the conversations list's
// persisted value (see chat-window.tsx) until the first stream in this
// session updates it.
const _contextTokens = new Map<string, number>()

// Per-thread re-render subscribers
const _subs = new Map<string, Set<() => void>>()

// What to tell the user when the server answered a chat request with an error status. 409 is the backend's
// per-conversation run lock: another tab (or request) is still running on this conversation.
function failureText(res: Response | null, fallback: string): string {
  if (res?.status === 409) return "This conversation is already running (in another tab or window). Wait for it to finish, then try again."
  // The backend refuses a new run when it is already running as many as it can (503), or when this user is sending too
  // fast (429). Nothing was started, so sending the same message again in a moment is safe.
  if (res?.status === 503) return "The server is busy right now, so your message was not sent. Wait a few seconds and send it again."
  if (res?.status === 429) return "You're sending messages too quickly. Wait a moment, then send it again."
  return fallback
}

// A send the server refused (or never answered), kept so the user can send exactly the same thing again with one click.
// `content` already carries any attachments block, so nothing is lost or uploaded twice. Cleared when the next send starts.
type FailedSend = { content: string; effort: ThinkingEffort; model?: Model; subagentModel?: Model; webSearch: boolean; userId: string; assistantId: string }
const _failedSend = new Map<string, FailedSend | null>()

// Global loading-change subscribers (for sidebar indicator)
const _loadingSubs = new Set<() => void>()

function _notify(tid: string) {
  _subs.get(tid)?.forEach(fn => fn())
}

function _setLoading(tid: string, val: boolean) {
  _loading.set(tid, val)
  _loadingSubs.forEach(fn => fn())
  _notify(tid)
}

export function getLoadingSet(): ReadonlySet<string> {
  const s = new Set<string>()
  _loading.forEach((v, k) => { if (v) s.add(k) })
  return s
}

// ── Utilities ─────────────────────────────────────────────────────────────────
function makeId() {
  return Math.random().toString(36).slice(2)
}

function findStreamingToolByIndex(parts: MessagePart[], chunkIndex: number): number {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]
    if (p.type === "tool" && p.tool.status === "streaming" && p.tool.chunkIndex === chunkIndex) return i
  }
  return -1
}

// Tool badges still running when a turn paused for the user (a bash approval, a clarifying question): resuming replays
// that call from scratch under a new run_id, so their own tool_end never comes. Marked done; the resumed run adds a
// fresh badge for the retried call.
function settleOpenTools(parts: MessagePart[]): MessagePart[] {
  return parts.map(p => p.type === "tool" && p.tool.status !== "done" ? { ...p, tool: { ...p.tool, status: "done" as const } } : p)
}

// ── Standalone stream processor ───────────────────────────────────────────────
// Captured threadId ensures updates go to the right thread even if user switched away.
// Reads one response to its end and says how far it got (see lib/run-stream.ts). Never throws: a cut connection is
// just an end without `done`, which the caller picks up again from the last event id.
async function runStream(body: ReadableStream<Uint8Array>, threadId: string, targetMsgId: string): Promise<ReadResult> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let batchId = 0
  let prevEventType = ""
  let ended = false
  let lastEventId: string | null = null
  // An event's id comes on the line before its data; it counts as read only once that data has been applied.
  let pendingId: string | null = null

  function updateMsg(updater: (m: Message) => Message) {
    _msgs.set(threadId, (_msgs.get(threadId) ?? []).map(m => m.id === targetMsgId ? updater(m) : m))
    _notify(threadId)
  }

  while (true) {
    let chunk: ReadableStreamReadResult<Uint8Array>
    try {
      chunk = await reader.read()
    } catch {
      break // the connection was cut: the caller picks the turn up again after lastEventId
    }
    const { done, value } = chunk
    if (done) break

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split("\n")
    buffer = lines.pop() ?? ""

    for (const line of lines) {
      const parsed = parseSSELine(line.trim())
      if (!parsed) continue
      if (parsed.kind === "id") {
        pendingId = parsed.id
        continue
      }
      const event = parsed.event

      switch (event.type) {
        case "thinking_token":
          updateMsg((m) => {
            const parts = [...m.parts]
            const last = parts[parts.length - 1]
            if (last?.type === "thinking") {
              parts[parts.length - 1] = { type: "thinking", content: last.content + event.content, isStreaming: true }
            } else {
              parts.push({ type: "thinking", content: event.content, isStreaming: true })
            }
            return { ...m, parts }
          })
          break

        case "token":
          updateMsg((m) => {
            const parts = [...m.parts]
            const last = parts[parts.length - 1]
            if (last?.type === "thinking" && last.isStreaming) {
              parts[parts.length - 1] = { ...last, isStreaming: false }
            }
            const updated = parts[parts.length - 1]
            if (updated?.type === "text") {
              parts[parts.length - 1] = { type: "text", content: updated.content + event.content }
            } else {
              parts.push({ type: "text", content: event.content })
            }
            return { ...m, parts }
          })
          break

        case "tool_chunk": {
          updateMsg((m) => {
            const parts = [...m.parts]
            const existing = findStreamingToolByIndex(parts, event.index)
            if (existing !== -1) {
              const p = parts[existing] as { type: "tool"; tool: ToolCall }
              parts[existing] = { ...p, tool: { ...p.tool, ...(event.name ? { name: event.name } : {}), argsStr: (p.tool.argsStr ?? "") + event.args_delta } }
            } else if (event.name) {
              parts.push({ type: "tool", tool: { name: event.name, chunkIndex: event.index, argsStr: event.args_delta, status: "streaming" } })
            }
            return { ...m, parts }
          })
          break
        }

        case "tool_start": {
          if (prevEventType !== "tool_start") batchId++
          const currentBatchId = String(batchId)
          updateMsg((m) => {
            const streamingIdx = m.parts.findIndex(
              (p) => p.type === "tool" && p.tool.name === event.name && p.tool.status === "streaming" &&
                     (!p.tool.run_id || p.tool.run_id === event.run_id)
            )
            if (streamingIdx !== -1) {
              return {
                ...m,
                parts: m.parts.map((p, i) => i === streamingIdx
                  ? { ...p, tool: { ...(p as { type: "tool"; tool: ToolCall }).tool, label: event.label, input: event.input, status: "running" as const, run_id: event.run_id, parent_run_id: currentBatchId, task_run_id: event.task_run_id } }
                  : p),
              }
            }
            return { ...m, parts: [...m.parts, { type: "tool" as const, tool: { name: event.name, label: event.label, input: event.input, status: "running" as const, run_id: event.run_id, parent_run_id: currentBatchId, task_run_id: event.task_run_id } }] }
          })
          break
        }

        case "tool_end":
          updateMsg((m) => {
            let matched = false
            const parts = m.parts.map((p) => {
              if (matched || p.type !== "tool") return p
              const tool = p.tool
              const byId = event.run_id && tool.run_id === event.run_id
              const byName = !event.run_id && tool.name === event.name && (tool.status === "running" || tool.status === "streaming")
              if (byId || byName) {
                matched = true
                let label = tool.label
                if (!label && tool.argsStr) { try { label = JSON.parse(tool.argsStr).label } catch { /**/ } }
                return { ...p, tool: { ...tool, label, output: event.output, citations: event.citations, images: event.images, status: "done" as const } }
              }
              return p
            })
            return { ...m, parts }
          })
          break

        case "viz":
          updateMsg((m) => ({ ...m, parts: [...m.parts, { type: "viz" as const, format: event.format, code: event.code, title: event.title, task_run_id: event.task_run_id }] }))
          break

        case "file":
          updateMsg((m) => ({ ...m, parts: [...m.parts, { type: "file" as const, name: event.name, mime: event.mime, size: event.size, path: event.path, thread_id: event.thread_id, task_run_id: event.task_run_id }] }))
          break

        case "todo_update":
          updateMsg((m) => {
            const parts = [...m.parts]
            // Match on task_run_id too — parallel subagents each keep their
            // own todo list, so a bare `type === "todos"` match would let
            // them clobber each other's widget instead of updating in place.
            const idx = parts.findIndex((p) => p.type === "todos" && p.task_run_id === event.task_run_id)
            const todosPart = { type: "todos" as const, todos: event.todos, task_run_id: event.task_run_id }
            if (idx !== -1) parts[idx] = todosPart
            else parts.push(todosPart)
            return { ...m, parts }
          })
          break

        case "tool_limit":
          updateMsg((m) => ({
            ...m,
            parts: [
              ...m.parts,
              {
                type: "tool_limit" as const,
                tool_name: event.tool_name,
                level: event.level,
                count: event.count,
                limit: event.limit,
                blocked: event.blocked,
                task_run_id: event.task_run_id,
              },
            ],
          }))
          break

        case "trace_id":
          // Sent once, right as the turn starts — before this message has
          // any content yet. Lets the feedback control (message-item.tsx)
          // submit a vote the instant it's clicked, with no wait for the
          // run to finish.
          updateMsg((m) => ({ ...m, trace_id: event.trace_id }))
          break

        case "usage":
          updateMsg((m) => ({
            ...m,
            usage: [
              ...(m.usage ?? []),
              {
                input_tokens: event.input_tokens,
                output_tokens: event.output_tokens,
                total_tokens: event.total_tokens,
              },
            ],
          }))
          break

        case "context_tokens":
          _contextTokens.set(threadId, event.tokens)
          _notify(threadId)
          break

        case "hitl_request":
          _hitl.set(threadId, { actions: event.actions, review_configs: event.review_configs })
          _notify(threadId)
          break

        case "clarify_request":
          _clarify.set(threadId, { question: event.question, options: event.options })
          _notify(threadId)
          break

        case "flow_node":
          updateMsg((m) => ({ ...m, parts: applyFlowNode(m.parts, event) }))
          break

        case "stopped":
          _stopped.set(threadId, true)
          updateMsg((m) => ({ ...m, isStreaming: false, parts: settleFlowSteps(m.parts.map(p => p.type === "thinking" ? { ...p, isStreaming: false } : p)) }))
          break

        case "resumed":
          // A replayed turn reaching the point where it was resumed (after a reload, see lib/run-stream.ts).
          updateMsg((m) => ({ ...m, parts: settleOpenTools(m.parts) }))
          break

        case "done":
          ended = true
          updateMsg((m) => ({ ...m, isStreaming: false, parts: settleFlowSteps(m.parts.map(p => p.type === "thinking" ? { ...p, isStreaming: false } : p)) }))
          break

        case "error":
          updateMsg((m) => ({ ...m, parts: [{ type: "text", content: `Error: ${event.message}` }], isStreaming: false }))
          break
      }
      prevEventType = event.type
      if (pendingId) {
        lastEventId = pendingId
        pendingId = null
      }
    }
  }
  return { ended, lastEventId }
}

type TokenGetter = () => string | null | undefined

const LOST_TEXT = "Lost the connection to this response. Reload the page to see where it is."

// Follow the thread's turn into message `targetId` until it ends, reconnecting after a cut connection. `after`: the id
// of the last event this tab already shows (null: from the start of the turn).
async function followTurn(tid: string, targetId: string, after: string | null, token: TokenGetter): Promise<FollowOutcome> {
  _setLoading(tid, true)
  try {
    const outcome = await followRun({
      after,
      open: (from) => apiFetch(watchPath(tid, from), token()).catch(() => null),
      read: (body) => runStream(body, tid, targetId),
    })
    if (outcome !== "done") {
      _msgs.set(tid, (_msgs.get(tid) ?? []).map(m => m.id !== targetId ? m : {
        ...m,
        isStreaming: false,
        parts: outcome === "lost" ? [...m.parts, { type: "text" as const, content: LOST_TEXT }] : m.parts,
      }))
      _notify(tid)
    }
    return outcome
  } finally {
    _setLoading(tid, false)
  }
}

type HistoryResponse = {
  messages: {
    role: string
    parts: MessagePart[]
    usage?: Message["usage"]
    trace_id?: string
    rating?: "up" | "down" | null
    comment?: string | null
  }[]
  is_pending: boolean
  // A turn is still running (in any tab, or none): `messages` stop before it, `turn` is its user message, and the
  // answer is replayed from the backend's record of the turn, then followed live.
  running?: boolean
  turn?: { role: "user"; parts: MessagePart[] } | null
}

// Load a conversation's messages. If a turn is still running (the page was reloaded, or it was started in another
// tab), show its user message and follow its answer: replayed from its first word, then live. Once it ends, load the
// saved messages again, so the page shows what any later visit will.
async function openHistory(id: string, token: TokenGetter): Promise<boolean> {
  if (_loading.get(id)) return false // this tab is following a turn here already
  const res = await apiFetch(`/api/v1/conversations/${id}/messages`, token())
  const data: HistoryResponse = await res.json()
  const loaded: Message[] = data.messages.map((m) => ({
    id: makeId(),
    role: m.role as "user" | "assistant" | "system",
    parts: m.parts,
    isStreaming: false,
    usage: m.usage,
    trace_id: m.trace_id,
    rating: m.rating,
    comment: m.comment,
  }))
  const running = !!data.running
  const answerId = makeId()
  if (running) {
    if (data.turn) loaded.push({ id: makeId(), role: "user", parts: data.turn.parts, isStreaming: false })
    loaded.push({ id: answerId, role: "assistant", parts: [], isStreaming: true })
  }
  _msgs.set(id, loaded)
  // A running turn is not an interrupted one.
  _interrupted.set(id, running ? false : (data.is_pending ?? false))
  _notify(id)
  if (running) {
    void followTurn(id, answerId, null, token).then((outcome) => {
      if (outcome !== "lost") return openHistory(id, token)
    })
  }
  return data.is_pending ?? false
}

// ── Hook ──────────────────────────────────────────────────────────────────────
export function useChat(threadId: string | null) {
  const [, rerender] = useState(0)
  const { data: session } = useSession()
  const accessToken = session?.accessToken
  // Read when a stream (re)connects, which can be long after the call that started it: always the newest token.
  const tokenRef = useRef(accessToken)
  useEffect(() => { tokenRef.current = accessToken }, [accessToken])
  const getToken = useCallback(() => tokenRef.current, [])

  // Subscribe to updates for this thread
  useEffect(() => {
    if (!threadId) return
    if (!_subs.has(threadId)) _subs.set(threadId, new Set())
    const fn = () => rerender(n => n + 1)
    _subs.get(threadId)!.add(fn)
    return () => { _subs.get(threadId)?.delete(fn) }
  }, [threadId])

  const messages = threadId ? (_msgs.get(threadId) ?? []) : []
  const isLoading = threadId ? (_loading.get(threadId) ?? false) : false
  const pendingHitl = threadId ? (_hitl.get(threadId) ?? null) : null
  const pendingClarify = threadId ? (_clarify.get(threadId) ?? null) : null
  const interrupted = threadId ? (_interrupted.get(threadId) ?? false) : false
  const stopped = threadId ? (_stopped.get(threadId) ?? false) : false
  const sendFailed = threadId ? !!_failedSend.get(threadId) : false
  const contextTokens = threadId ? (_contextTokens.get(threadId) ?? null) : null

  const loadHistory = useCallback((id: string): Promise<boolean> => openHistory(id, getToken), [getToken])

  // A turn was started (202): follow it from `after` in the answer, the last event this tab already shows.
  const _follow = useCallback(async (res: Response, tid: string, targetId: string) => {
    const started = (await res.json().catch(() => null)) as { after?: string } | null
    await followTurn(tid, targetId, started?.after ?? null, getToken)
  }, [getToken])

  const sendMessage = useCallback(
    async (content: string, thinking_effort: ThinkingEffort = "high", model?: Model, subagentModel?: Model, webSearch: boolean = true) => {
      if (!threadId) return
      _hitl.set(threadId, null)
      _clarify.set(threadId, null)
      _interrupted.set(threadId, false)
      _stopped.set(threadId, false)
      _failedSend.set(threadId, null)

      const userMsg: Message = { id: makeId(), role: "user", parts: [{ type: "text", content }], isStreaming: false }
      const assistantId = makeId()
      const assistantMsg: Message = { id: assistantId, role: "assistant", parts: [], isStreaming: true }
      _msgs.set(threadId, [...(_msgs.get(threadId) ?? []), userMsg, assistantMsg])
      _notify(threadId)

      const res = await apiFetch("/api/v1/chat/runs", accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thread_id: threadId,
          content,
          thinking_effort,
          model: model?.id,
          subagent_model: subagentModel?.id,
          web_search: webSearch,
        }),
      }).catch(() => null)

      if (!res?.ok) {
        _msgs.set(threadId, (_msgs.get(threadId) ?? []).map(m =>
          m.id === assistantId ? { ...m, parts: [{ type: "text" as const, content: failureText(res, "Failed to connect to server.") }], isStreaming: false } : m
        ))
        if (canResendChat(res ? res.status : null)) {
          _failedSend.set(threadId, { content, effort: thinking_effort, model, subagentModel, webSearch, userId: userMsg.id, assistantId })
        }
        _notify(threadId)
        return
      }
      await _follow(res, threadId, assistantId)
    },
    [threadId, accessToken, _follow]
  )

  // Send the refused message again, exactly as it was. The failed pair is removed first so it is not shown twice.
  const retrySend = useCallback(async () => {
    if (!threadId) return
    const failed = _failedSend.get(threadId)
    if (!failed) return
    _failedSend.set(threadId, null)
    _msgs.set(threadId, (_msgs.get(threadId) ?? []).filter(m => m.id !== failed.userId && m.id !== failed.assistantId))
    _notify(threadId)
    await sendMessage(failed.content, failed.effort, failed.model, failed.subagentModel, failed.webSearch)
  }, [threadId, sendMessage])

  const resumeMessage = useCallback(
    async (decision: "approve" | "reject", model?: Model, subagentModel?: Model, webSearch: boolean = true) => {
      if (!threadId) return
      const msgs = _msgs.get(threadId) ?? []
      let resumeId = ""
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "assistant") { resumeId = msgs[i].id; break }
      }
      if (!resumeId) return

      _hitl.set(threadId, null)
      _clarify.set(threadId, null)
      _stopped.set(threadId, false)
      _msgs.set(threadId, msgs.map(m => {
        if (m.id !== resumeId) return m
        // Resuming re-executes the interrupted tool call from scratch with a
        // fresh run_id (LangGraph replays the whole node, not just what's left
        // of it) — so its original tool_start will never get a matching
        // tool_end from this new stream. Resolve any still-running/streaming
        // badges now so they don't spin forever; the resume stream then adds
        // its own fresh badge for the retried call.
        return { ...m, parts: settleOpenTools(m.parts), isStreaming: true }
      }))
      _notify(threadId)

      const res = await apiFetch("/api/v1/chat/runs/resume", accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thread_id: threadId,
          decision,
          model: model?.id,
          subagent_model: subagentModel?.id,
          web_search: webSearch,
        }),
      }).catch(() => null)

      if (!res?.ok) {
        _msgs.set(threadId, (_msgs.get(threadId) ?? []).map(m =>
          m.id === resumeId ? { ...m, parts: [...m.parts, { type: "text" as const, content: failureText(res, "Failed to resume.") }], isStreaming: false } : m
        ))
        _notify(threadId)
        return
      }
      await _follow(res, threadId, resumeId)
    },
    [threadId, accessToken, _follow]
  )

  const resumeClarify = useCallback(
    async (answer: string, model?: Model, subagentModel?: Model, webSearch: boolean = true) => {
      if (!threadId) return
      const msgs = _msgs.get(threadId) ?? []
      let resumeId = ""
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "assistant") { resumeId = msgs[i].id; break }
      }
      if (!resumeId) return

      _clarify.set(threadId, null)
      _hitl.set(threadId, null)
      _stopped.set(threadId, false)
      _msgs.set(threadId, msgs.map(m => {
        if (m.id !== resumeId) return m
        // Same reasoning as resumeMessage: resuming replays the interrupted
        // ask_user call from scratch with a fresh run_id, so its tool_start
        // (already suppressed as a badge, but tracked internally) will never
        // get a matching tool_end from this new stream.
        return { ...m, parts: settleOpenTools(m.parts), isStreaming: true }
      }))
      _notify(threadId)

      const res = await apiFetch("/api/v1/chat/runs/resume_clarify", accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          thread_id: threadId,
          answer,
          model: model?.id,
          subagent_model: subagentModel?.id,
          web_search: webSearch,
        }),
      }).catch(() => null)

      if (!res?.ok) {
        _msgs.set(threadId, (_msgs.get(threadId) ?? []).map(m =>
          m.id === resumeId ? { ...m, parts: [...m.parts, { type: "text" as const, content: failureText(res, "Failed to resume.") }], isStreaming: false } : m
        ))
        _notify(threadId)
        return
      }
      await _follow(res, threadId, resumeId)
    },
    [threadId, accessToken, _follow]
  )

  const stopMessage = useCallback(async () => {
    if (!threadId) return
    // No need to touch local state here: the in-flight runStream() for this
    // thread will receive the backend's "stopped" + "done" SSE lines once
    // chat_service.stop() cancels the run, and followTurn's `finally` clears
    // isLoading the same way it does for a normal completion. That holds for a
    // turn this tab picked up after a reload too.
    await apiFetch("/api/v1/chat/stop", accessToken, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ thread_id: threadId }),
    }).catch(() => {})
  }, [threadId, accessToken])

  // Caller updates its own UI optimistically on success rather than
  // re-fetching to confirm — the vote/comment already arrive with the next
  // .../messages load (see loadHistory above), so there's nothing to
  // re-fetch here.
  const submitFeedback = useCallback(
    async (traceId: string, rating: "up" | "down", comment?: string) => {
      if (!threadId) return
      const res = await apiFetch("/api/v1/chat/feedback", accessToken, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ thread_id: threadId, trace_id: traceId, rating, comment: comment || null }),
      })
      if (!res.ok) throw new Error(`feedback submit failed: ${res.status}`)
    },
    [threadId, accessToken]
  )

  return { messages, isLoading, pendingHitl, pendingClarify, interrupted, stopped, sendFailed, retrySend, contextTokens, sendMessage, resumeMessage, resumeClarify, stopMessage, loadHistory, submitFeedback }
}

// ── Sidebar loading hook ───────────────────────────────────────────────────────
export function useLoadingThreadIds(): ReadonlySet<string> {
  const [, rerender] = useState(0)
  useEffect(() => {
    const fn = () => rerender(n => n + 1)
    _loadingSubs.add(fn)
    return () => { _loadingSubs.delete(fn) }
  }, [])
  return getLoadingSet()
}
