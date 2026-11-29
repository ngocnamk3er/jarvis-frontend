"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import { Loader2, Search } from "lucide-react"
import { adminApi } from "@/lib/admin-api"
import type { AdminUser, Department, RoleInfo } from "@/types/admin"
import type { Me } from "@/types/me"
import { LEVEL_LABEL, Notice, message, selectClass } from "./shared"

// Every user and their role (admins only). A role is one of three, each with everything of the one below it.
export function UsersTab({ token, me }: { token?: string; me: Me }) {
  const [users, setUsers] = useState<AdminUser[] | null>(null)
  const [roles, setRoles] = useState<RoleInfo[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [notice, setNotice] = useState<{ kind: "error" | "ok"; text: string } | null>(null)
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const [u, r, d] = await Promise.all([adminApi.users(token), adminApi.roles(token), adminApi.departments(token)])
      setUsers(u)
      setRoles(r)
      setDepartments(d)
    } catch (e) {
      setUsers([])
      setNotice({ kind: "error", text: message(e) })
    }
  }, [token])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
  }, [load])

  const title = (name?: string) => roles.find((r) => r.name === name)?.title ?? name ?? ""
  const placesOf = useMemo(() => {
    const out = new Map<string, { name: string; level: string }[]>()
    for (const d of departments) for (const m of d.members) out.set(m.id, [...(out.get(m.id) ?? []), { name: d.name, level: m.level }])
    return out
  }, [departments])
  const shown = (users ?? []).filter((u) =>
    `${u.username} ${u.email} ${u.name}`.toLowerCase().includes(query.trim().toLowerCase()))

  async function change(u: AdminUser, role: string) {
    setBusy(u.id)
    try {
      await adminApi.setRole(token, u.id, role)
      setNotice({ kind: "ok", text: `${u.username} is now ${title(role)}. It applies from their next sign-in or token refresh (a few minutes).` })
      await load()
    } catch (e) {
      setNotice({ kind: "error", text: message(e) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div>
      {notice && <Notice {...notice} onClose={() => setNotice(null)} />}
      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        {roles.map((r) => (
          <div key={r.name} className="rounded-xl border border-[#E0E7FF] bg-white p-3">
            <p className="text-[13px] font-semibold text-gray-900">{r.title}</p>
            <p className="mt-1 text-[12px] leading-[17px] text-gray-500">{r.description}</p>
          </div>
        ))}
      </div>
      <label className="mb-3 flex items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 py-1.5">
        <Search className="size-3.5 text-gray-400" />
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a user"
               className="flex-1 bg-transparent text-[13px] outline-none" aria-label="Find a user" />
      </label>
      {users === null ? (
        <div className="flex justify-center py-10 text-gray-400"><Loader2 className="size-5 animate-spin" /></div>
      ) : (
        <ul className="divide-y divide-gray-100 rounded-xl border border-[#E0E7FF] bg-white">
          {shown.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-[13.5px] font-medium text-gray-900">
                  {u.username}{u.id === me.id && <span className="ml-1.5 text-[11px] font-normal text-gray-400">(you)</span>}
                </p>
                <p className="text-[12px] text-gray-500">{u.email || "no email"}</p>
                {(placesOf.get(u.id) ?? []).length > 0 && (
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {(placesOf.get(u.id) ?? []).map((p) => (
                      <span key={p.name} className="rounded-full bg-[#EEF0FF] px-2 py-0.5 text-[11px] text-[#4550e0]"
                            title={LEVEL_LABEL[p.level as keyof typeof LEVEL_LABEL]}>
                        {p.name} · {p.level}
                      </span>
                    ))}
                  </div>
                )}
              </div>
              <select
                aria-label={`Role of ${u.username}`}
                value={u.role}
                disabled={u.id === me.id || busy === u.id}
                title={u.id === me.id ? "Nobody changes their own role" : undefined}
                onChange={(e) => change(u, e.target.value)}
                className={selectClass}
              >
                {roles.map((r) => <option key={r.name} value={r.name}>{r.title}</option>)}
              </select>
            </li>
          ))}
          {shown.length === 0 && <li className="px-4 py-6 text-center text-[13px] text-gray-400">No one matches.</li>}
        </ul>
      )}
    </div>
  )
}
