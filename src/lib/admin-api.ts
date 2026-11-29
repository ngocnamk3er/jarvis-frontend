// The admin page's calls (jarvis-backend app/api/v1/endpoints/admin.py) and /me.
import { apiFetch } from "@/lib/api-client"
import type { AdminUser, AuditEntry, Department, MemberLevel, RoleInfo } from "@/types/admin"
import type { Me } from "@/types/me"

export class AdminApiError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function call<T>(token: string | undefined, path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await apiFetch(path, token, init)
  } catch {
    throw new AdminApiError("The backend is not reachable.", 0)
  }
  if (!res.ok) {
    let message = `Request failed (${res.status}).`
    try {
      const body = await res.json()
      if (typeof body?.detail === "string") message = body.detail
    } catch {
      // not JSON
    }
    throw new AdminApiError(message, res.status)
  }
  return (res.status === 204 ? undefined : await res.json()) as T
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
})

export const adminApi = {
  me: (t?: string) => call<Me>(t, "/api/v1/me"),
  roles: (t?: string) => call<RoleInfo[]>(t, "/api/v1/admin/roles"),
  users: (t?: string) => call<AdminUser[]>(t, "/api/v1/admin/users"),
  setRole: (t: string | undefined, userId: string, role: string) =>
    call<{ role: string }>(t, `/api/v1/admin/users/${encodeURIComponent(userId)}/role`, json("PUT", { role })),
  departments: (t?: string) => call<Department[]>(t, "/api/v1/admin/departments"),
  createDepartment: (t: string | undefined, name: string) =>
    call<Department>(t, "/api/v1/admin/departments", json("POST", { name })),
  deleteDepartment: (t: string | undefined, id: string) =>
    call<void>(t, `/api/v1/admin/departments/${encodeURIComponent(id)}`, { method: "DELETE" }),
  setLevel: (t: string | undefined, deptId: string, userId: string, level: MemberLevel) =>
    call<unknown>(t, `/api/v1/admin/departments/${encodeURIComponent(deptId)}/members/${encodeURIComponent(userId)}`,
      json("PUT", { level })),
  audit: (t: string | undefined, action?: string) =>
    call<AuditEntry[]>(t, `/api/v1/admin/audit?limit=300${action ? `&action=${encodeURIComponent(action)}` : ""}`),
}
