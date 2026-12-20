import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

process.env.NOCTORIUM_LOCAL_DB = mkdtempSync(join(tmpdir(), "noctorium-recent-"))

const r = await import("../src/lib/recent.ts")
const { db } = await import("../src/lib/db.ts")

const [user] = (await db()`
  INSERT INTO users (email, email_key, display_name, password_hash) VALUES ('r@example.com', 'r@example.com', 'R', NULL) RETURNING id
`) as { id: number }[]
const id = Number(user.id)

const song = (songId: string, day: number) => ({
  provider: "YOUTUBE_MUSIC", id: songId, title: `Song ${songId}`, artist: "Band", sourceUrl: `https://music.youtube.com/watch?v=${songId}`,
  playedAt: new Date(Date.UTC(2026, 0, day)).toISOString(),
})

test("the phone's and the PC's plays end up as one list, newest first, each song once", async () => {
  await r.addRecentSongs(id, [song("a", 1), song("b", 3)])
  const list = await r.addRecentSongs(id, [song("c", 2), song("a", 4)])
  assert.ok(Array.isArray(list))
  assert.deepEqual(list.map((s) => s.id), ["a", "b", "c"])
  assert.deepEqual((await r.recentSongs(id)).map((s) => s.id), ["a", "b", "c"])
  // An older play of a song does not move it back down.
  await r.addRecentSongs(id, [song("a", 1)])
  assert.equal((await r.recentSongs(id))[0].id, "a")
})

test("only the newest ten are kept", async () => {
  await r.addRecentSongs(id, Array.from({ length: 14 }, (_, i) => song(`n${i}`, 10 + i)))
  const list = await r.recentSongs(id)
  assert.equal(list.length, 10)
  assert.equal(list[0].id, "n13")
})

test("a song without what it takes to play it again is refused, and so is the future", async () => {
  assert.ok("error" in (await r.addRecentSongs(id, [{ ...song("x", 1), sourceUrl: "" }])))
  assert.ok("error" in (await r.addRecentSongs(id, [{ ...song("x", 1), playedAt: "2999-01-01T00:00:00Z" }])))
  assert.ok("error" in (await r.addRecentSongs(id, "nope")))
})
