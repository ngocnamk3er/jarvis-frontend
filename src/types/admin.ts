// The admin page's API (jarvis-backend app/api/v1/endpoints/admin.py).
export type RoleInfo = { name: string; title: string; description: string; permissions: string[] }

export type AdminUser = { id: string; username: string; email: string; name: string; enabled?: boolean; role?: string }

export type MemberLevel = "none" | "member" | "editor" | "manager"

export type Department = {
  id: string
  name: string
  members: (AdminUser & { level: Exclude<MemberLevel, "none"> })[]
}

export type AuditEntry = {
  id: number
  at: string
  actor_id: string
  actor_name: string
  action: string
  target: string
  details: Record<string, unknown>
}
