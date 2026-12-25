import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

process.env.NOCTORIUM_LOCAL_DB = mkdtempSync(join(tmpdir(), "noctorium-people-"))

const p = await import("../src/lib/people.ts")
const { db } = await import("../src/lib/db.ts")
const { signInWith } = await import("../src/lib/identity.ts")

async function newUser(username: string, name = username): Promise<number> {
  const [user] = (await db()`
    INSERT INTO users (email, email_key, display_name, password_hash, username)
    VALUES (${`${username}@example.com`}, ${`${username}@example.com`}, ${name}, NULL, ${username}) RETURNING id
  `) as { id: number }[]
  return Number(user.id)
}

const ada = await newUser("ada", "Ada Lovelace")
const bo = await newUser("bo_b", "Bo")
const cy = await newUser("cyrus", "Cy")
const names = (list: { username: string }[] | null) => list?.map((x) => x.username)

test("following back is what makes friends, and only both ways", async () => {
  const followed = await p.follow(ada, "bo_b")
  assert.ok(!("error" in followed))
  assert.deepEqual([followed.following, followed.followsYou, followed.friends], [true, false, false])
  assert.deepEqual(names(await p.people(ada, "ada", "friends")), [])
  const back = await p.follow(bo, "ADA")
  assert.ok(!("error" in back) && back.friends)
  assert.deepEqual(names(await p.people(ada, "ada", "friends")), ["bo_b"])
  // Twice is once.
  await p.follow(bo, "ada")
  assert.deepEqual(await p.standing(ada), { username: "ada", private: false, shareListening: true, friendsActivity: false, friends: 1, followers: 1, following: 1 })
  await p.unfollow(ada, "bo_b")
  assert.deepEqual(names(await p.people(bo, "bo_b", "friends")), [])
  assert.deepEqual(names(await p.people(ada, "ada", "followers")), ["bo_b"])
  await p.follow(ada, "bo_b")
  // And a follower can be taken off.
  await p.removeFollower(ada, "bo_b")
  assert.deepEqual(await p.standing(ada), { username: "ada", private: false, shareListening: true, friendsActivity: false, friends: 0, followers: 0, following: 1 })
  assert.deepEqual(await p.follow(ada, "ada"), { error: "That is you." })
  assert.deepEqual(await p.follow(ada, "nobody"), { error: "There is nobody with that username." })
})

test("public by default; a private account's rest is for its friends", async () => {
  assert.equal((await p.profile(cy, "ada"))?.visible, true)
  assert.deepEqual(await p.setPrivate(ada, true), { private: true })
  const stranger = (await p.profile(cy, "ada"))!
  assert.deepEqual([stranger.name, stranger.private, stranger.visible, stranger.followers, stranger.followed, stranger.joined], ["Ada Lovelace", true, false, null, null, null])
  assert.equal(await p.people(cy, "ada", "followers"), null)
  // Following is not enough.
  await p.follow(cy, "ada")
  assert.equal((await p.profile(cy, "ada"))?.visible, false)
  assert.equal(await p.people(cy, "ada", "friends"), null)
  await p.follow(ada, "cyrus")
  const friend = (await p.profile(cy, "ada"))!
  assert.deepEqual([friend.friends, friend.visible, friend.followers], [true, true, 1])
  assert.deepEqual(names(await p.people(cy, "ada", "followers")), ["cyrus"])
  // Their own is always theirs.
  assert.equal((await p.profile(ada, "ada"))?.visible, true)
  await p.unfollow(ada, "cyrus")
  assert.equal((await p.profile(cy, "ada"))?.visible, false)
  assert.ok("error" in (await p.setPrivate(ada, "yes")))
  await p.setPrivate(ada, false)
})

test("people are found by username or name, never by email", async () => {
  assert.deepEqual(names(await p.search(bo, "@ada")), ["ada"])
  assert.deepEqual(names(await p.search(bo, "lovelace")), ["ada"])
  assert.deepEqual(names(await p.search(ada, "ada")), [], "not oneself")
  assert.deepEqual(await p.search(bo, "example.com"), [])
  assert.deepEqual(await p.search(bo, "a"), [], "a letter is not a search")
  // Characters LIKE reads are only characters.
  assert.deepEqual(await p.search(ada, "%%"), [])
  assert.deepEqual(names(await p.search(ada, "o_b")), ["bo_b"])
  // An account named by its email is neither found by it nor shown by it.
  await newUser("quiet_one", "secret@mail.test")
  assert.deepEqual(await p.search(ada, "secret"), [])
  assert.equal((await p.search(ada, "quiet_one"))[0].name, "quiet_one")
  // Exactly that first.
  await newUser("cyr", "Other")
  assert.deepEqual(names(await p.search(ada, "cyr")), ["cyr", "cyrus"])
  const found = (await p.search(bo, "cyrus"))[0]
  assert.deepEqual(Object.keys(found).sort(), ["avatarUrl", "following", "followsYou", "friends", "name", "private", "username"])
})

test("a username is one person's", async () => {
  assert.deepEqual(await p.setUsername(bo, "@New.Name"), { username: "new.name" })
  assert.deepEqual(await p.setUsername(cy, "NEW.NAME"), { error: "Somebody already has that username." })
  assert.deepEqual(await p.setUsername(bo, "new.name"), { username: "new.name" })
  for (const bad of ["ab", "a".repeat(21), "has space", "naïve", "_start", "end.", "two..dots", "Noctorium", "admin", "", null, 7, "a/b"]) {
    assert.ok("error" in (await p.setUsername(cy, bad)), String(bad))
  }
})

test("every account has a username, made from its name and never its email", async () => {
  const made = await signInWith({ provider: "discord", id: "900", name: "Zoë Ünïcode!", email: null })
  assert.match((await p.standing(made.id)).username, /^zoeunicode_[0-9a-f]{6}$/)
  assert.match(p.usernameFor("me@mail.test"), /^listener_/)
  assert.match(p.usernameFor("音楽"), /^listener_/)
  // An account made by anything that does not say one.
  const [row] = (await db()`INSERT INTO users (display_name) VALUES ('Plain') RETURNING username`) as { username: string }[]
  assert.match(row.username, /^listener_[0-9a-f]{8}$/)
})

test("deleting an account takes its follows with it", async () => {
  const gone = await newUser("goner")
  await p.follow(gone, "cyrus")
  await p.follow(cy, "goner")
  const before = await p.standing(cy)
  await db()`DELETE FROM users WHERE id = ${gone}`
  const after = await p.standing(cy)
  assert.deepEqual([after.friends, after.followers, after.following], [before.friends - 1, before.followers - 1, before.following - 1])
})

test("what somebody plays is seen as their profile is, and not at all once they stop sharing it", async () => {
  const dee = await newUser("dee_plays")
  const eve = await newUser("eve_looks")
  const fay = await newUser("fay_friend")
  await db()`INSERT INTO now_playing (user_id, track) VALUES (${dee}, ${JSON.stringify({ title: "Song", artist: "Band" })}::jsonb)`
  for (const [i, title] of ["One", "Two"].entries()) {
    await db()`INSERT INTO plays (user_id, client_id, provider, track_id, title, artist, ms_played, played_at)
               VALUES (${dee}, ${`c${i}`}, 'youtube', ${`t${i}`}, ${title}, 'Band', 1000, ${new Date(Date.UTC(2026, 0, 1 + i)).toISOString()})`
  }
  const seen = async (asker: number) => {
    const found = await p.profile(asker, "dee_plays")
    return [found?.nowPlaying?.title ?? null, found?.recentPlays?.map((x) => x.title) ?? null]
  }

  // Public: anybody signed in.
  assert.deepEqual(await seen(eve), ["Song", ["Two", "One"]])
  // Private: friends and themselves only.
  await p.setPrivate(dee, true)
  await p.follow(dee, "fay_friend")
  await p.follow(fay, "dee_plays")
  assert.deepEqual(await seen(eve), [null, null])
  assert.deepEqual(await seen(fay), ["Song", ["Two", "One"]])
  assert.deepEqual(await seen(dee), ["Song", ["Two", "One"]])
  // Not shared: nobody else, whatever the profile.
  assert.deepEqual(await p.setShareListening(dee, false), { shareListening: false })
  assert.deepEqual(await seen(fay), [null, null])
  assert.deepEqual(await seen(dee), ["Song", ["Two", "One"]], "their own, still")
  assert.equal((await p.standing(dee)).shareListening, false)
  assert.deepEqual(await p.setShareListening(dee, "yes"), { error: "Share what you play, or not?" })

  // A player that went quiet long ago is not playing now.
  await p.setShareListening(dee, true)
  await db()`UPDATE now_playing SET updated_at = now() - interval '1 hour' WHERE user_id = ${dee}`
  assert.deepEqual(await seen(fay), [null, ["Two", "One"]])
})

test("friends' activity: friends alone, who switched it on, while something plays; the room only there", async () => {
  const eve = await newUser("eve_e")
  const fay = await newUser("fay_f")
  const gus = await newUser("gus_g")
  const plays = (id: number) => db()`INSERT INTO now_playing (user_id, track, room) VALUES (${id}, ${JSON.stringify({ title: "Song", artist: "Somebody" })}::jsonb, 'ABC234')`
  await plays(fay)
  await plays(gus)
  await p.follow(eve, "fay_f")
  await p.follow(fay, "eve_e")
  await p.follow(eve, "gus_g")
  assert.deepEqual(await p.activity(eve), [], "off until switched on")
  assert.deepEqual(await p.setFriendsActivity(fay, true), { friendsActivity: true })
  await p.setFriendsActivity(gus, true)
  const [one, ...others] = await p.activity(eve)
  assert.deepEqual([one.username, one.nowPlaying.title, one.room, one.friends, others.length], ["fay_f", "Song", "ABC234", true, 0], "following is not being friends")
  assert.deepEqual(await p.activity(ada), [], "a stranger")
  // Private is no matter to a friend.
  await p.setPrivate(fay, true)
  assert.equal((await p.activity(eve)).length, 1)
  // A profile, which others may open, never says the room.
  assert.ok(!JSON.stringify(await p.profile(eve, "fay_f")).includes("ABC234"))
  assert.ok(!JSON.stringify(await p.profile(ada, "gus_g")).includes("ABC234"))
  // An old one is over.
  await db()`UPDATE now_playing SET updated_at = now() - interval '1 hour' WHERE user_id = ${fay}`
  assert.deepEqual(await p.activity(eve), [])
  await db()`UPDATE now_playing SET updated_at = now() WHERE user_id = ${fay}`
  await p.setFriendsActivity(fay, false)
  assert.deepEqual(await p.activity(eve), [])
  assert.deepEqual(await db()`SELECT room FROM now_playing WHERE user_id = ${fay}`, [{ room: null }])
  assert.ok("error" in (await p.setFriendsActivity(fay, "yes")))
})
