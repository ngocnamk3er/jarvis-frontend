// Small pieces the admin tabs share.
import { CircleAlert, CircleCheck, X } from "lucide-react"
import type { MemberLevel } from "@/types/admin"

export const LEVEL_LABEL: Record<Exclude<MemberLevel, "none">, string> = {
  member: "Member · reads",
  editor: "Editor · reads and changes",
  manager: "Manager · also decides who is in",
}

export function Notice({ kind, text, onClose }: { kind: "error" | "ok"; text: string; onClose: () => void }) {
  const Icon = kind === "error" ? CircleAlert : CircleCheck
  return (
    <div role={kind === "error" ? "alert" : "status"}
         className={`mb-4 flex items-start gap-2 rounded-xl border px-3 py-2 text-[12.5px] ${
           kind === "error" ? "border-red-100 bg-red-50 text-red-700" : "border-emerald-100 bg-emerald-50 text-emerald-700"}`}>
      <Icon className="mt-0.5 size-3.5 shrink-0" />
      <span className="flex-1">{text}</span>
      <button type="button" onClick={onClose} aria-label="Dismiss" className="opacity-60 hover:opacity-100"><X className="size-3.5" /></button>
    </div>
  )
}

export const selectClass =
  "rounded-lg border border-gray-200 bg-white px-2 py-1 text-[12.5px] text-gray-700 outline-none focus:border-[#5661f6] disabled:bg-gray-50 disabled:text-gray-400"

export function message(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong."
}
