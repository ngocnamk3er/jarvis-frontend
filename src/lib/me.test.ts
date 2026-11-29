// Run with: npm test   (node --test; Node strips the types itself)
import { test } from "node:test"
import assert from "node:assert/strict"
import { isStaff, PERM, type Me } from "../types/me.ts"

const me = (permissions: string[], manages: string[] = []): Me => ({
  id: "u", username: "u", email: "", role: "jarvis-user", role_title: "User", permissions, departments: [], manages,
  admin_configured: true,
})

test("the admin page is for admins and department managers only", () => {
  assert.equal(isStaff(null), false)
  assert.equal(isStaff(me(["chat.use", "files.use", PERM.FLOWS])), false)
  assert.equal(isStaff(me(["chat.use"], ["ke-toan"])), true)
  assert.equal(isStaff(me([PERM.USERS])), true)
  assert.equal(isStaff(me([PERM.DEPARTMENTS])), true)
})
