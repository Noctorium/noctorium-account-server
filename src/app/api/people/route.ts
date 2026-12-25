import { LISTS, activity, people, search, standing, type List } from "@/lib/people"
import { bucket, tooManyAttempts } from "@/lib/rate-limit"
import { consume } from "@/lib/rate-limit-store"
import { currentSession } from "@/lib/session"
import { jsonError } from "@/lib/validate"

export const runtime = "nodejs"

/** Enough to type a name letter by letter many times over, and too few to walk through everybody. */
const SEARCHES = { limit: 150, windowSeconds: 5 * 60 }

/**
 * `?q=` finds people by username or name; `?list=friends|followers|following` is the asker's own; `?activity` is what
 * their friends are playing now; none of them is their own standing.
 */
export async function GET(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  const asked = new URL(request.url).searchParams
  const q = asked.get("q")
  if (q !== null) {
    const tries = await consume(bucket("people-search", String(session.userId)), SEARCHES)
    if (!tries.allowed) return tooManyAttempts(tries.retryAfterSeconds)
    return Response.json({ people: await search(session.userId, q) })
  }
  if (asked.has("activity")) return Response.json({ people: await activity(session.userId) })
  const you = await standing(session.userId)
  const list = asked.get("list")
  if (list === null) return Response.json({ you })
  if (!LISTS.includes(list as List)) return jsonError("Unknown list.", 400)
  return Response.json({ you, people: await people(session.userId, you.username, list as List, Number(asked.get("page")) || 0) })
}
