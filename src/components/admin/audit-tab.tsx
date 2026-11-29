"use client"

import { useCallback, useEffect, useState } from "react"
import { Loader2 } from "lucide-react"
import { adminApi } from "@/lib/admin-api"
import type { AuditEntry } from "@/types/admin"
import { Notice, message } from "./shared"

const FILTERS = [
  { label: "All", prefix: "" },
  { label: "Roles", prefix: "role." },
  { label: "Membership", prefix: "department.member" },
  { label: "Departments", prefix: "department.create" },
  { label: "Documents", prefix: "department.file." },
  { label: "Refused", prefix: "access." },
]

const TONE: Record<string, string> = {
  role: "bg-violet-50 text-violet-700",
  department: "bg-[#EEF0FF] text-[#4550e0]",
  access: "bg-red-50 text-red-700",
}

// What an entry says, in a line.
function summary(e: AuditEntry): string {
  const d = e.details as Record<string, string | number | null>
  switch (e.action) {
    case "role.change": return `${d.before} → ${d.after}`
    case "department.member": return `${d.username}: ${d.before} → ${d.after}`
    case "access.denied": return `${d.method ?? ""} ${d.path ?? ""}`.trim()
    default:
      return e.action.startsWith("department.file.") ? String(d.name ?? d.node ?? "") : ""
  }
}

// The audit log, newest first (admins only).
export function AuditTab({ token }: { token?: string }) {
  const [prefix, setPrefix] = useState("")
  const [entries, setEntries] = useState<AuditEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      setEntries(await adminApi.audit(token, prefix || undefined))
    } catch (e) {
      setEntries([])
      setError(message(e))
    }
  }, [token, prefix])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
  }, [load])

  return (
    <div>
      {error && <Notice kind="error" text={error} onClose={() => setError(null)} />}
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button key={f.label} type="button" aria-pressed={prefix === f.prefix} onClick={() => setPrefix(f.prefix)}
                  className={`rounded-full px-3 py-1 text-[12px] font-medium ${prefix === f.prefix ? "bg-[#5661f6] text-white" : "bg-white text-gray-600 hover:bg-[#EEF0FF]"}`}>
            {f.label}
          </button>
        ))}
      </div>
      {entries === null ? (
        <div className="flex justify-center py-10 text-gray-400"><Loader2 className="size-5 animate-spin" /></div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[#E0E7FF] bg-white">
          <table className="w-full text-left text-[12.5px]">
            <thead className="border-b border-gray-100 text-[11px] uppercase tracking-wide text-gray-400">
              <tr><th className="px-3 py-2 font-medium">When</th><th className="px-3 py-2 font-medium">Who</th>
                <th className="px-3 py-2 font-medium">What</th><th className="px-3 py-2 font-medium">On</th><th className="px-3 py-2 font-medium">Detail</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="whitespace-nowrap px-3 py-2 text-gray-500">{new Date(e.at).toLocaleString()}</td>
                  <td className="px-3 py-2 text-gray-800">{e.actor_name || e.actor_id.slice(0, 8)}</td>
                  <td className="px-3 py-2">
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${TONE[e.action.split(".")[0]] ?? "bg-gray-100 text-gray-600"}`}>{e.action}</span>
                  </td>
                  <td className="px-3 py-2 text-gray-700">{e.target}</td>
                  <td className="px-3 py-2 text-gray-500">{summary(e)}</td>
                </tr>
              ))}
              {entries.length === 0 && <tr><td colSpan={5} className="px-3 py-6 text-center text-gray-400">Nothing yet.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
