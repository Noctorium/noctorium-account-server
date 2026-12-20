import { bucket, tooManyAttempts } from "@/lib/rate-limit"
import { consume } from "@/lib/rate-limit-store"
import { addRecentSongs, recentSongs } from "@/lib/recent"
import { currentSession } from "@/lib/session"
import { jsonError, readJson } from "@/lib/validate"

export const runtime = "nodejs"

const LIMIT = { limit: 120, windowSeconds: 15 * 60 }

/** Home's Jump back in for the account: `{"songs": [...]}`, newest first. */
export async function GET(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  return Response.json({ songs: await recentSongs(session.userId) })
}

/** `{"songs": [...]}` played on this device, merged into the account's by when each was played; replies as GET does. */
export async function PUT(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  const tries = await consume(bucket("recent", String(session.userId)), LIMIT)
  if (!tries.allowed) return tooManyAttempts(tries.retryAfterSeconds)
  const body = await readJson(request)
  if (!body) return jsonError("Send a JSON body.", 400)
  const result = await addRecentSongs(session.userId, body.songs)
  if ("error" in result) return jsonError(result.error, 400)
  return Response.json({ songs: result })
}
