import { LISTS, follow, people, profile, removeFollower, unfollow, type List } from "@/lib/people"
import { bucket, tooManyAttempts } from "@/lib/rate-limit"
import { consume } from "@/lib/rate-limit-store"
import { currentSession } from "@/lib/session"
import { jsonError, readJson } from "@/lib/validate"

export const runtime = "nodejs"

type Context = { params: Promise<{ username: string }> }

const FOLLOWS = { limit: 100, windowSeconds: 15 * 60 }

/** Somebody's profile; with `?list=friends|followers|following`, those people, where the asker may see them. */
export async function GET(request: Request, { params }: Context) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  const { username } = await params
  const asked = new URL(request.url).searchParams
  const list = asked.get("list")
  if (list === null) {
    const found = await profile(session.userId, username)
    return found ? Response.json({ person: found }) : jsonError("There is nobody with that username.", 404)
  }
  if (!LISTS.includes(list as List)) return jsonError("Unknown list.", 400)
  const found = await people(session.userId, username, list as List, Number(asked.get("page")) || 0)
  return found ? Response.json({ people: found }) : jsonError("Only their friends can see that.", 403)
}

/** `{"action": "follow" | "unfollow" | "remove"}`: the last takes them off the asker's own followers. */
export async function POST(request: Request, { params }: Context) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  // A form on another site can send this site's cookie but not this type.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return jsonError("Send a JSON body.", 415)
  const tries = await consume(bucket("follow", String(session.userId)), FOLLOWS)
  if (!tries.allowed) return tooManyAttempts(tries.retryAfterSeconds)
  const { username } = await params
  const body = await readJson(request)
  const act = body?.action === "follow" ? follow : body?.action === "unfollow" ? unfollow : body?.action === "remove" ? removeFollower : null
  if (!act) return jsonError("Unknown action.", 400)
  const result = await act(session.userId, username)
  return "error" in result ? jsonError(result.error, 400) : Response.json({ person: result })
}
