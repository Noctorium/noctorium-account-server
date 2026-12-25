import { randomBytes } from "node:crypto"
import { db } from "./db.ts"
import { avatarUrlFor, type Refusal } from "./profile.ts"

/**
 * Other people on Noctorium: finding them by username, following them, and friends -- two people who follow each other.
 *
 * An account is public unless its owner makes it private. A private one is still found, by its name and picture, or
 * nobody could follow it and be followed back; the rest of it is for its friends. Nothing here ever says an email
 * address or an account's number.
 */

export type Person = {
  username: string
  name: string
  avatarUrl: string | null
  private: boolean
  /** The asker follows them; they follow the asker; both. */
  following: boolean
  followsYou: boolean
  friends: boolean
}

export type Profile = Person & {
  you: boolean
  /** Whether the asker may see the rest: it is public, or a friend's, or their own. */
  visible: boolean
  followers: number | null
  followed: number | null
  joined: string | null
  /** What they are playing now; null when nothing, or where the asker may not see it or they share none. */
  nowPlaying: NowPlaying | null
  /** Their last plays, newest first; null where the asker may not see them or they share none. */
  recentPlays: Play[] | null
}

/** A player's "now playing" as the stats service keeps it, and when it was last said. */
export type NowPlaying = {
  title: string
  artist: string
  album?: string
  artworkUrl?: string
  url?: string
  provider?: string
  durationMs?: number
  positionMs?: number
  updatedAt: string
}

export type Play = { title: string; artist: string; provider: string; playedAt: string }

const RECENT = 10
/** A player that stops without saying so -- closed, out of signal -- leaves its row behind; past this it is old. */
const NOW_PLAYING_MINUTES = 20

export const LISTS = ["friends", "followers", "following"] as const
export type List = (typeof LISTS)[number]

const refuse = (error: string): Refusal => ({ error })

const MOST_FOLLOWED = 2_000
const PAGE = 100
const FOUND = 20

// --- Usernames

/** Names that would be taken for Noctorium itself, or for an address of its own. */
const RESERVED = new Set(["noctorium", "admin", "administrator", "moderator", "support", "help", "official", "staff", "system", "api", "people", "dashboard", "login", "signup", "settings", "me", "you", "null", "undefined"])

/** A username as typed, or what is wrong with it. An @ in front is how people write them. */
export function cleanUsername(value: unknown): { username: string } | Refusal {
  const name = typeof value === "string" ? value.trim().replace(/^@/, "").toLowerCase() : ""
  if (!/^[a-z0-9_.]{3,20}$/.test(name)) return refuse("A username is 3 to 20 letters, numbers, dots or underscores.")
  if (/^[._]|[._]$|\.\./.test(name)) return refuse("A username cannot start or end with a dot or underscore.")
  if (RESERVED.has(name)) return refuse("That username is not available.")
  return { username: name }
}

/** A username for a new account, from its name: never from an email address somebody gave as one. */
export function usernameFor(displayName: string): string {
  const plain = displayName.includes("@") ? "" : displayName.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12)
  return `${plain || "listener"}_${randomBytes(3).toString("hex")}`
}

export async function setUsername(userId: number, value: unknown): Promise<Refusal | { username: string }> {
  const clean = cleanUsername(value)
  if ("error" in clean) return clean
  try {
    await db()`UPDATE users SET username = ${clean.username} WHERE id = ${userId}`
  } catch (error) {
    // The unique index decides, so two people asking at once cannot both have it.
    if ((error as { code?: string }).code === "23505") return refuse("Somebody already has that username.")
    throw error
  }
  return clean
}

export async function setShareListening(userId: number, value: unknown): Promise<Refusal | { shareListening: boolean }> {
  if (typeof value !== "boolean") return refuse("Share what you play, or not?")
  await db()`UPDATE users SET share_listening = ${value} WHERE id = ${userId}`
  return { shareListening: value }
}

/** Whether friends see what is played now, and the room, in their Friends row. Switching it off takes the room back at once. */
export async function setFriendsActivity(userId: number, value: unknown): Promise<Refusal | { friendsActivity: boolean }> {
  if (typeof value !== "boolean") return refuse("Show friends what you play, or not?")
  await db()`UPDATE users SET friends_activity = ${value} WHERE id = ${userId}`
  if (!value) await db()`UPDATE now_playing SET room = NULL WHERE user_id = ${userId}`
  return { friendsActivity: value }
}

export async function setPrivate(userId: number, value: unknown): Promise<Refusal | { private: boolean }> {
  if (typeof value !== "boolean") return refuse("Public or private?")
  await db()`UPDATE users SET is_private = ${value} WHERE id = ${userId}`
  return { private: value }
}

// --- Finding

type Row = { username: string; display_name: string; avatar_key: string | null; is_private: boolean; following: boolean; follows_you: boolean }

/** An account whose name is an email address is shown by its username instead. */
const person = (r: Row): Person => ({
  username: r.username,
  name: r.display_name.includes("@") ? r.username : r.display_name,
  avatarUrl: avatarUrlFor(r.avatar_key),
  private: r.is_private,
  following: r.following,
  followsYou: r.follows_you,
  friends: r.following && r.follows_you,
})

export async function search(me: number, typed: string): Promise<Person[]> {
  const text = typed.trim().replace(/^@/, "").toLowerCase().slice(0, 40)
  if (text.length < 2) return []
  const inside = `%${text.replace(/[\\%_]/g, "\\$&")}%`
  const rows = (await db()`
    SELECT u.username, u.display_name, u.avatar_key, u.is_private,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ${me} AND f.followed_id = u.id) AS following,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = u.id AND f.followed_id = ${me}) AS follows_you
    FROM users u
    WHERE u.id <> ${me}
      AND (u.username LIKE ${inside} OR (lower(u.display_name) LIKE ${inside} AND u.display_name NOT LIKE '%@%'))
    ORDER BY (u.username = ${text}) DESC, (u.username LIKE ${inside.slice(1)}) DESC, length(u.username), u.username
    LIMIT ${FOUND}
  `) as unknown as Row[]
  return rows.map(person)
}

async function idOf(username: string): Promise<number | null> {
  const clean = username.replace(/^@/, "").toLowerCase()
  const [row] = (await db()`SELECT id FROM users WHERE username = ${clean}`) as unknown as { id: number }[]
  return row ? Number(row.id) : null
}

export async function profile(me: number, username: string): Promise<Profile | null> {
  const id = await idOf(username)
  if (id === null) return null
  const [r] = (await db()`
    SELECT u.username, u.display_name, u.avatar_key, u.is_private, u.created_at, u.share_listening,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ${me} AND f.followed_id = u.id) AS following,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = u.id AND f.followed_id = ${me}) AS follows_you,
           (SELECT count(*) FROM follows f WHERE f.followed_id = u.id)::int AS followers,
           (SELECT count(*) FROM follows f WHERE f.follower_id = u.id)::int AS followed
    FROM users u WHERE u.id = ${id}
  `) as unknown as (Row & { created_at: string | Date; share_listening: boolean; followers: number; followed: number })[]
  if (!r) return null
  const shown = person(r)
  const you = id === me
  const visible = you || !r.is_private || shown.friends
  const listening = visible && (you || r.share_listening) ? await listeningOf(id) : null
  return {
    ...shown,
    you,
    visible,
    followers: visible ? r.followers : null,
    followed: visible ? r.followed : null,
    joined: visible ? new Date(r.created_at).toISOString() : null,
    nowPlaying: listening?.nowPlaying ?? null,
    recentPlays: listening?.recentPlays ?? null,
  }
}

async function listeningOf(id: number): Promise<{ nowPlaying: NowPlaying | null; recentPlays: Play[] }> {
  const [now, plays] = await Promise.all([
    db()`SELECT track, updated_at FROM now_playing
         WHERE user_id = ${id} AND updated_at > now() - make_interval(mins => ${NOW_PLAYING_MINUTES})`,
    db()`SELECT title, artist, provider, played_at FROM plays WHERE user_id = ${id} ORDER BY played_at DESC LIMIT ${RECENT}`,
  ])
  const [row] = now as unknown as { track: Omit<NowPlaying, "updatedAt"> | string; updated_at: string | Date }[]
  const track = row && (typeof row.track === "string" ? JSON.parse(row.track) : row.track)
  return {
    nowPlaying: track ? { ...track, updatedAt: new Date(row.updated_at).toISOString() } : null,
    recentPlays: (plays as unknown as { title: string; artist: string; provider: string; played_at: string | Date }[]).map((p) => ({
      title: p.title,
      artist: p.artist,
      provider: p.provider,
      playedAt: new Date(p.played_at).toISOString(),
    })),
  }
}

/** The people of one of `username`'s lists, newest first; null where the asker may not see it. */
export async function people(me: number, username: string, list: List, page = 0): Promise<Person[] | null> {
  const id = await idOf(username)
  if (id === null) return null
  // Who somebody's friends are follows from the other two, so all three are behind the same door.
  if (!(await profile(me, username))?.visible) return null
  const rows = (await db()`
    SELECT u.username, u.display_name, u.avatar_key, u.is_private,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = ${me} AND f.followed_id = u.id) AS following,
           EXISTS (SELECT 1 FROM follows f WHERE f.follower_id = u.id AND f.followed_id = ${me}) AS follows_you
    FROM users u
    LEFT JOIN follows theirs ON theirs.follower_id = u.id AND theirs.followed_id = ${id}
    LEFT JOIN follows ours ON ours.follower_id = ${id} AND ours.followed_id = u.id
    WHERE CASE ${list}::text
      WHEN 'followers' THEN theirs.follower_id IS NOT NULL
      WHEN 'following' THEN ours.follower_id IS NOT NULL
      ELSE theirs.follower_id IS NOT NULL AND ours.follower_id IS NOT NULL END
    ORDER BY GREATEST(theirs.created_at, ours.created_at) DESC, u.username
    LIMIT ${PAGE} OFFSET ${Math.max(0, Math.floor(page)) * PAGE}
  `) as unknown as Row[]
  return rows.map(person)
}

// --- Friends' activity

/** A friend, what they play now, and the room they are in, if any. */
export type Activity = Person & { nowPlaying: NowPlaying; room: string | null }

/** The asker's friends who show them what they play and are playing now, the latest first. */
export async function activity(me: number): Promise<Activity[]> {
  const rows = (await db()`
    SELECT u.username, u.display_name, u.avatar_key, u.is_private, true AS following, true AS follows_you, n.track, n.room, n.updated_at
    FROM follows mine
    JOIN follows theirs ON theirs.follower_id = mine.followed_id AND theirs.followed_id = mine.follower_id
    JOIN users u ON u.id = mine.followed_id
    JOIN now_playing n ON n.user_id = u.id
    WHERE mine.follower_id = ${me} AND u.friends_activity
      AND n.updated_at > now() - make_interval(mins => ${NOW_PLAYING_MINUTES})
    ORDER BY n.updated_at DESC
    LIMIT 50
  `) as unknown as (Row & { track: Omit<NowPlaying, "updatedAt"> | string; room: string | null; updated_at: string | Date })[]
  return rows.map((r) => ({
    ...person(r),
    nowPlaying: { ...(typeof r.track === "string" ? JSON.parse(r.track) : r.track), updatedAt: new Date(r.updated_at).toISOString() },
    room: r.room,
  }))
}

// --- Following

export async function follow(me: number, username: string): Promise<Refusal | Profile> {
  const id = await idOf(username)
  if (id === null) return refuse("There is nobody with that username.")
  if (id === me) return refuse("That is you.")
  const [{ n }] = (await db()`SELECT count(*)::int AS n FROM follows WHERE follower_id = ${me}`) as unknown as { n: number }[]
  if (n >= MOST_FOLLOWED) return refuse(`You follow ${MOST_FOLLOWED} people, which is as many as there can be.`)
  await db()`INSERT INTO follows (follower_id, followed_id) VALUES (${me}, ${id}) ON CONFLICT DO NOTHING`
  return (await profile(me, username))!
}

export async function unfollow(me: number, username: string): Promise<Refusal | Profile> {
  const id = await idOf(username)
  if (id === null) return refuse("There is nobody with that username.")
  await db()`DELETE FROM follows WHERE follower_id = ${me} AND followed_id = ${id}`
  return (await profile(me, username))!
}

/** Takes somebody off the asker's followers, and so off their friends. */
export async function removeFollower(me: number, username: string): Promise<Refusal | Profile> {
  const id = await idOf(username)
  if (id === null) return refuse("There is nobody with that username.")
  await db()`DELETE FROM follows WHERE follower_id = ${id} AND followed_id = ${me}`
  return (await profile(me, username))!
}

/** What an account screen shows of one's own. */
export async function standing(me: number): Promise<{ username: string; private: boolean; shareListening: boolean; friendsActivity: boolean; friends: number; followers: number; following: number }> {
  const [r] = (await db()`
    SELECT u.username, u.is_private AS private, u.share_listening AS "shareListening", u.friends_activity AS "friendsActivity",
           (SELECT count(*) FROM follows f WHERE f.followed_id = u.id)::int AS followers,
           (SELECT count(*) FROM follows f WHERE f.follower_id = u.id)::int AS following,
           (SELECT count(*) FROM follows f JOIN follows b ON b.follower_id = f.followed_id AND b.followed_id = f.follower_id WHERE f.follower_id = u.id)::int AS friends
    FROM users u WHERE u.id = ${me}
  `) as unknown as { username: string; private: boolean; shareListening: boolean; friendsActivity: boolean; friends: number; followers: number; following: number }[]
  return r
}
