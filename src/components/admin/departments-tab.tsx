"use client"

import { useCallback, useEffect, useState } from "react"
import { Building2, Loader2, Plus, Trash2, UserMinus, X } from "lucide-react"
import { adminApi } from "@/lib/admin-api"
import type { AdminUser, Department, MemberLevel } from "@/types/admin"
import type { Me } from "@/types/me"
import { LEVEL_LABEL, Notice, message, selectClass } from "./shared"

type Props = { token?: string; me: Me; isAdmin: boolean }

// Departments and who is in them. An admin sees and changes all of them, managers included; a department's manager
// sees only theirs and puts people in or out of it as members or editors.
export function DepartmentsTab({ token, me, isAdmin }: Props) {
  const [departments, setDepartments] = useState<Department[] | null>(null)
  const [people, setPeople] = useState<AdminUser[]>([])
  const [notice, setNotice] = useState<{ kind: "error" | "ok"; text: string } | null>(null)
  const [newName, setNewName] = useState("")

  const load = useCallback(async () => {
    try {
      const [d, u] = await Promise.all([adminApi.departments(token), adminApi.users(token)])
      setDepartments(d)
      setPeople(u)
    } catch (e) {
      setDepartments([])
      setNotice({ kind: "error", text: message(e) })
    }
  }, [token])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
  }, [load])

  async function act(run: () => Promise<unknown>, ok: string) {
    try {
      await run()
      setNotice({ kind: "ok", text: ok })
      await load()
    } catch (e) {
      setNotice({ kind: "error", text: message(e) })
    }
  }

  async function create() {
    const name = newName.trim()
    if (!name) return
    await act(() => adminApi.createDepartment(token, name), `${name} is set up, with its editors and managers groups.`)
    setNewName("")
  }

  return (
    <div>
      {notice && <Notice {...notice} onClose={() => setNotice(null)} />}
      {isAdmin && (
        <form onSubmit={(e) => { e.preventDefault(); create() }} className="mb-5 flex gap-2">
          <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="New department, e.g. Pháp chế"
                 aria-label="New department name" maxLength={60}
                 className="flex-1 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-[13px] outline-none focus:border-[#5661f6]" />
          <button type="submit" disabled={!newName.trim()}
                  className="flex items-center gap-1.5 rounded-full bg-[#5661f6] px-3.5 py-1.5 text-[13px] font-medium text-white hover:bg-[#4550e0] disabled:opacity-50">
            <Plus className="size-3.5" />Create
          </button>
        </form>
      )}
      {departments === null ? (
        <div className="flex justify-center py-10 text-gray-400"><Loader2 className="size-5 animate-spin" /></div>
      ) : departments.length === 0 ? (
        <p className="py-8 text-center text-[13px] text-gray-400">No departments yet.</p>
      ) : (
        <div className="space-y-4">
          {departments.map((d) => (
            <DepartmentCard key={d.id} d={d} me={me} isAdmin={isAdmin} people={people} act={act} token={token} />
          ))}
        </div>
      )}
    </div>
  )
}

function DepartmentCard({ d, me, isAdmin, people, act, token }: {
  d: Department; me: Me; isAdmin: boolean; people: AdminUser[]; token?: string
  act: (run: () => Promise<unknown>, ok: string) => Promise<void>
}) {
  const [confirming, setConfirming] = useState(false)
  const [adding, setAdding] = useState("")
  const [addLevel, setAddLevel] = useState<MemberLevel>("member")
  const levels: Exclude<MemberLevel, "none">[] = isAdmin ? ["member", "editor", "manager"] : ["member", "editor"]
  const outside = people.filter((p) => !d.members.some((m) => m.id === p.id))
  // A manager changes neither themselves nor another manager: managers are an admin's to appoint.
  const editable = (m: Department["members"][number]) => isAdmin || (m.id !== me.id && m.level !== "manager")
  const setLevel = (userId: string, username: string, level: MemberLevel) =>
    act(() => adminApi.setLevel(token, d.id, userId, level),
        level === "none" ? `${username} is out of ${d.name}.` : `${username} is now ${level} of ${d.name}.`)

  return (
    <section className="rounded-xl border border-[#E0E7FF] bg-white" aria-label={d.name}>
      <header className="flex items-center gap-2.5 border-b border-gray-100 px-4 py-3">
        <span className="flex size-7 items-center justify-center rounded-lg bg-[#EEF0FF] text-[#5661f6]"><Building2 className="size-3.5" /></span>
        <h3 className="flex-1 text-[14px] font-semibold text-gray-900">{d.name}</h3>
        <span className="text-[12px] text-gray-400">{d.members.length} {d.members.length === 1 ? "person" : "people"}</span>
        {isAdmin && (confirming ? (
          <span className="flex items-center gap-1.5 text-[12px]">
            <button type="button" onClick={() => act(() => adminApi.deleteDepartment(token, d.id), `${d.name} is removed.`)}
                    className="font-semibold text-red-600 hover:underline">Delete {d.name}</button>
            <button type="button" onClick={() => setConfirming(false)} aria-label="Cancel" className="text-gray-400"><X className="size-3.5" /></button>
          </span>
        ) : (
          <button type="button" onClick={() => setConfirming(true)} aria-label={`Delete ${d.name}`} className="text-gray-400 hover:text-red-500">
            <Trash2 className="size-4" />
          </button>
        ))}
      </header>
      <ul className="divide-y divide-gray-50">
        {d.members.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-4 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-[13px] text-gray-800">{m.username}{m.id === me.id && <span className="ml-1.5 text-[11px] text-gray-400">(you)</span>}</p>
              <p className="text-[11.5px] text-gray-400">{m.email}</p>
            </div>
            {editable(m) ? (
              <>
                <select aria-label={`Level of ${m.username} in ${d.name}`} value={m.level} className={selectClass}
                        onChange={(e) => setLevel(m.id, m.username, e.target.value as MemberLevel)}>
                  {levels.map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
                </select>
                <button type="button" onClick={() => setLevel(m.id, m.username, "none")} aria-label={`Remove ${m.username} from ${d.name}`}
                        className="text-gray-400 hover:text-red-500"><UserMinus className="size-4" /></button>
              </>
            ) : (
              <span className="text-[12px] text-gray-500" title={m.level === "manager" ? "Only an admin changes a manager" : "Not your own place"}>
                {LEVEL_LABEL[m.level]}
              </span>
            )}
          </li>
        ))}
        {d.members.length === 0 && <li className="px-4 py-3 text-[12.5px] text-gray-400">No one is in it yet.</li>}
      </ul>
      <form onSubmit={(e) => { e.preventDefault(); if (adding) setLevel(adding, people.find((p) => p.id === adding)?.username ?? "", addLevel).then(() => setAdding("")) }}
            className="flex flex-wrap items-center gap-2 border-t border-gray-100 px-4 py-2.5">
        <select aria-label={`Person to add to ${d.name}`} value={adding} onChange={(e) => setAdding(e.target.value)} className={`${selectClass} min-w-0 flex-1`}>
          <option value="">Add someone…</option>
          {outside.map((p) => <option key={p.id} value={p.id}>{p.username}{p.email ? ` · ${p.email}` : ""}</option>)}
        </select>
        <select aria-label={`Level for the new member of ${d.name}`} value={addLevel} onChange={(e) => setAddLevel(e.target.value as MemberLevel)} className={selectClass}>
          {levels.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
        <button type="submit" disabled={!adding} className="rounded-full px-3 py-1 text-[12.5px] font-medium text-[#5661f6] hover:bg-[#EEF0FF] disabled:opacity-40">Add</button>
      </form>
    </section>
  )
}
