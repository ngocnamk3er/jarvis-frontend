// GET /api/v1/me — the signed-in user's role, what it allows, and their departments. The UI shows and hides by it;
// the backend checks every request on its own regardless (jarvis-backend app/core/rbac.py).
export type DepartmentLevel = "member" | "editor" | "manager"

export type Me = {
  id: string
  username: string
  email: string
  role: string
  role_title: string
  permissions: string[]
  departments: { id: string; name: string; level: DepartmentLevel }[]
  manages: string[] // department ids whose members this user decides on
  admin_configured: boolean
}

export const PERM = {
  FLOWS: "flows.manage",
  MCP: "mcp.manage",
  MODELS: "models.manage",
  USERS: "users.manage",
  DEPARTMENTS: "departments.manage",
  AUDIT: "audit.read",
} as const

// Whether the admin page has anything for this user: admins, and the managers of a department.
export function isStaff(me: Me | null): boolean {
  if (!me) return false
  return me.permissions.includes(PERM.USERS) || me.permissions.includes(PERM.DEPARTMENTS) || me.manages.length > 0
}
