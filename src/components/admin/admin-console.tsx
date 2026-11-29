"use client"

import { useState } from "react"
import Link from "next/link"
import { ArrowLeft, CircleAlert, Loader2, ShieldCheck } from "lucide-react"
import { useSession } from "next-auth/react"
import { useMe } from "@/hooks/use-me"
import { isStaff, PERM } from "@/types/me"
import { AuditTab } from "./audit-tab"
import { DepartmentsTab } from "./departments-tab"
import { UsersTab } from "./users-tab"

type Tab = "users" | "departments" | "audit"

// /admin: users and roles, departments and who is in them, the audit log — each shown to whoever may use it.
export function AdminConsole() {
  const { data: session } = useSession()
  const { me, can } = useMe()
  const [chosen, setChosen] = useState<Tab | null>(null)
  const isAdmin = can(PERM.DEPARTMENTS)
  const tabs: { id: Tab; label: string }[] = [
    ...(can(PERM.USERS) ? [{ id: "users" as Tab, label: "Users & roles" }] : []),
    ...(isAdmin || (me?.manages.length ?? 0) > 0 ? [{ id: "departments" as Tab, label: "Departments" }] : []),
    ...(can(PERM.AUDIT) ? [{ id: "audit" as Tab, label: "Audit log" }] : []),
  ]
  const tab = tabs.find((t) => t.id === chosen)?.id ?? tabs[0]?.id

  return (
    <div className="min-h-screen bg-[#F7F8FF]">
      <div className="mx-auto w-full max-w-4xl px-6 py-8">
        <Link href="/" className="flex items-center gap-1 text-[12.5px] font-medium text-gray-500 hover:text-[#5661f6]">
          <ArrowLeft className="size-3.5" />Back to chat
        </Link>
        <div className="mt-4 flex items-center gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-[#5661f6] text-white"><ShieldCheck className="size-4.5" /></span>
          <div>
            <h1 className="text-[20px] font-bold text-gray-900">Admin</h1>
            {me && <p className="text-[12.5px] text-gray-500">Signed in as {me.username} · {me.role_title}</p>}
          </div>
        </div>

        {!me ? (
          <div className="flex justify-center py-16 text-gray-400"><Loader2 className="size-5 animate-spin" /></div>
        ) : !isStaff(me) ? (
          <p className="mt-10 rounded-xl border border-[#E0E7FF] bg-white p-6 text-center text-[13.5px] text-gray-600">
            The admin page is for admins and department managers. Your role is {me.role_title}.
          </p>
        ) : (
          <>
            {!me.admin_configured && (
              <div className="mt-6 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] text-amber-800">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                The backend has no Keycloak admin client yet (KEYCLOAK_ADMIN_CLIENT_SECRET), so users and departments cannot be read or changed here.
              </div>
            )}
            <div role="tablist" aria-label="Admin sections" className="mt-6 mb-5 flex gap-1 border-b border-[#E0E7FF]">
              {tabs.map((t) => (
                <button key={t.id} role="tab" aria-selected={t.id === tab} onClick={() => setChosen(t.id)}
                        className={`-mb-px border-b-2 px-3 py-2 text-[13px] font-medium ${
                          t.id === tab ? "border-[#5661f6] text-[#5661f6]" : "border-transparent text-gray-500 hover:text-gray-800"}`}>
                  {t.label}
                </button>
              ))}
            </div>
            {tab === "users" && <UsersTab token={session?.accessToken} me={me} />}
            {tab === "departments" && <DepartmentsTab token={session?.accessToken} me={me} isAdmin={isAdmin} />}
            {tab === "audit" && <AuditTab token={session?.accessToken} />}
          </>
        )}
      </div>
    </div>
  )
}
