import { db } from "./db.ts"
import type { Refusal } from "./profile.ts"

/**
 * An app's settings, kept for the account's other devices once the listener switches that on.
 *
 * One flat list of settings by name. A device sends only what was changed on it, so two devices changing different
 * things at once both keep their change; the same setting changed on both is the later one's. What the names and values
 * mean is the apps' business: here they are only bounded.
 */

export type Settings = Record<string, unknown>
export type Kept = { settings: Settings; version: number }

const MOST_SETTINGS = 500
/** Custom bars and themes are the big ones; everything together is some tens of kilobytes. */
export const MOST_BYTES = 256 * 1024
const TOO_MUCH = "Those settings are too big to keep."

const kept = (row: { settings: Settings | string; version: number } | undefined): Kept | null =>
  row ? { settings: typeof row.settings === "string" ? JSON.parse(row.settings) : row.settings, version: Number(row.version) } : null

export function cleanSettings(value: unknown): Settings | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const names = Object.keys(value)
  return names.length <= MOST_SETTINGS && names.every((n) => /^[A-Za-z][A-Za-z0-9.]{0,79}$/.test(n)) ? (value as Settings) : null
}

export async function appSettings(userId: number): Promise<Kept | null> {
  const rows = await db()`SELECT settings, version FROM app_settings WHERE user_id = ${userId}`
  return kept(rows[0] as { settings: Settings; version: number } | undefined)
}

/** Puts `changes` over what is kept, or in place of all of it, and returns the whole as it now is. */
export async function changeAppSettings(userId: number, sent: unknown, replace: boolean): Promise<Kept | Refusal> {
  const changes = cleanSettings(sent)
  if (!changes) return { error: "Send the settings as an object of names and values." }
  const text = JSON.stringify(changes)
  if (Buffer.byteLength(text) > MOST_BYTES) return { error: TOO_MUCH }
  // Merged by the database, in one statement, so two devices at the same instant cannot lose each other's change.
  const rows = await db()`
    INSERT INTO app_settings AS a (user_id, settings) VALUES (${userId}, ${text}::jsonb)
    ON CONFLICT (user_id) DO UPDATE
      SET settings = CASE WHEN ${replace}::boolean THEN EXCLUDED.settings ELSE a.settings || EXCLUDED.settings END,
          version = a.version + 1, updated_at = now()
      WHERE ${replace}::boolean OR octet_length((a.settings || EXCLUDED.settings)::text) <= ${MOST_BYTES}
    RETURNING settings, version`
  return kept(rows[0] as { settings: Settings; version: number } | undefined) ?? { error: TOO_MUCH }
}

export async function forgetAppSettings(userId: number): Promise<void> {
  await db()`DELETE FROM app_settings WHERE user_id = ${userId}`
}
