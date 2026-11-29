"use client"

import { useEffect, useState } from "react"
import { useSession } from "next-auth/react"
import { adminApi } from "@/lib/admin-api"
import type { Me } from "@/types/me"

// One /me request per access token, shared by every component that asks (the sidebar, the side panel, pages).
const cache = new Map<string, Promise<Me | null>>()

function load(token: string): Promise<Me | null> {
  let hit = cache.get(token)
  if (!hit) {
    hit = adminApi.me(token).catch(() => null)
    cache.set(token, hit)
  }
  return hit
}

// The signed-in user's role and permissions; `can` is false until they are known, so nothing a role might not
// allow shows before the answer is in.
export function useMe() {
  const { data: session } = useSession()
  const token = session?.accessToken
  const [me, setMe] = useState<Me | null>(null)

  useEffect(() => {
    if (!token) return
    let cancelled = false
    load(token).then((m) => {
      if (!cancelled) setMe(m)
    })
    return () => {
      cancelled = true
    }
  }, [token])

  return { me, can: (perm: string) => !!me?.permissions.includes(perm) }
}
