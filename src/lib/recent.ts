import { db } from "./db.ts"

/** One song of Home's Jump back in: enough for any app to show it and play it again. */
export type RecentSong = {
  provider: string
  id: string
  title: string
  artist: string
  artworkUrl: string | null
  sourceUrl: string
  durationMs: number | null
  playedAt: string
}

export const RECENT_SONGS = 10

const text = (value: unknown, max: number): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null

/** A song as a client sent it, checked field by field; null if it is not one. */
export function cleanSong(value: unknown): RecentSong | null {
  if (!value || typeof value !== "object") return null
  const v = value as Record<string, unknown>
  const provider = text(v.provider, 40)
  const id = text(v.id, 500)
  const title = text(v.title, 500)
  const sourceUrl = text(v.sourceUrl, 2000)
  const played = typeof v.playedAt === "string" ? Date.parse(v.playedAt) : NaN
  if (!provider || !id || !title || !sourceUrl || Number.isNaN(played)) return null
  // A clock far ahead would keep a song at the top for ever.
  if (played > Date.now() + 5 * 60_000) return null
  const duration = typeof v.durationMs === "number" && Number.isFinite(v.durationMs) && v.durationMs >= 0 ? Math.round(v.durationMs) : null
  return {
    provider,
    id,
    title,
    artist: (typeof v.artist === "string" ? v.artist : "").slice(0, 500),
    artworkUrl: text(v.artworkUrl, 2000),
    sourceUrl,
    durationMs: duration,
    playedAt: new Date(played).toISOString(),
  }
}

/** Both lists as one: each song once, at the last time it was played anywhere, newest first, the newest ten. */
export function merged(a: RecentSong[], b: RecentSong[]): RecentSong[] {
  const newest = new Map<string, RecentSong>()
  for (const song of [...a, ...b]) {
    const key = `${song.provider}:${song.id}`
    const held = newest.get(key)
    if (!held || Date.parse(song.playedAt) > Date.parse(held.playedAt)) newest.set(key, song)
  }
  return [...newest.values()].sort((x, y) => Date.parse(y.playedAt) - Date.parse(x.playedAt)).slice(0, RECENT_SONGS)
}

export async function recentSongs(userId: number): Promise<RecentSong[]> {
  const [row] = (await db()`SELECT songs FROM recent_songs WHERE user_id = ${userId}`) as { songs: RecentSong[] | string }[]
  if (!row) return []
  return typeof row.songs === "string" ? JSON.parse(row.songs) : row.songs
}

/** Adds what a device played to the account's list and returns the list as it now is. */
export async function addRecentSongs(userId: number, sent: unknown): Promise<RecentSong[] | { error: string }> {
  if (!Array.isArray(sent) || sent.length > 50) return { error: "Send up to 50 songs." }
  const songs = sent.map(cleanSong)
  if (songs.some((s) => s === null)) return { error: "A song is missing its provider, id, title, sourceUrl or playedAt." }
  // shortcut: read, merge, write; two devices writing in the same instant can lose one song, which its next play puts back.
  const list = merged(await recentSongs(userId), songs as RecentSong[])
  await db()`INSERT INTO recent_songs (user_id, songs, updated_at) VALUES (${userId}, ${JSON.stringify(list)}::jsonb, now())
             ON CONFLICT (user_id) DO UPDATE SET songs = EXCLUDED.songs, updated_at = now()`
  return list
}
