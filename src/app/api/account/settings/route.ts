import { appSettings, changeAppSettings, forgetAppSettings } from "@/lib/app-settings"
import { bucket, tooManyAttempts } from "@/lib/rate-limit"
import { consume } from "@/lib/rate-limit-store"
import { currentSession } from "@/lib/session"
import { jsonError, readJson } from "@/lib/validate"

export const runtime = "nodejs"

const LIMIT = { limit: 200, windowSeconds: 15 * 60 }

/** The settings kept for the account's devices: `{"settings": {...}, "version": n}`, or `{"settings": null}` with none kept. */
export async function GET(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  return Response.json((await appSettings(session.userId)) ?? { settings: null, version: 0 })
}

/** `{"settings": {...}}` changed on this device, put over the kept ones, or with `"replace": true` in their place; replies as GET does. */
export async function PUT(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  // A form on another site can send this site's cookie but not this type.
  if (!request.headers.get("content-type")?.startsWith("application/json")) return jsonError("Send a JSON body.", 415)
  const tries = await consume(bucket("settings", String(session.userId)), LIMIT)
  if (!tries.allowed) return tooManyAttempts(tries.retryAfterSeconds)
  const body = await readJson(request)
  if (!body) return jsonError("Send a JSON body.", 400)
  const result = await changeAppSettings(session.userId, body.settings, body.replace === true)
  return "error" in result ? jsonError(result.error, 400) : Response.json(result)
}

/** Forgets the kept settings; every device keeps its own. */
export async function DELETE(request: Request) {
  const session = await currentSession(request)
  if (!session) return jsonError("Not signed in.", 401)
  await forgetAppSettings(session.userId)
  return new Response(null, { status: 204 })
}
