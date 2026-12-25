import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

process.env.NOCTORIUM_LOCAL_DB = mkdtempSync(join(tmpdir(), "noctorium-app-settings-"))

const s = await import("../src/lib/app-settings.ts")
const { db } = await import("../src/lib/db.ts")

const newUser = async (name: string) => {
  const [user] = (await db()`INSERT INTO users (email, email_key, display_name, username) VALUES (${name}, ${name}, ${name}, ${name}) RETURNING id`) as { id: number }[]
  return Number(user.id)
}
const ada = await newUser("ada")
const bo = await newUser("bob")

test("only what changed is sent, and the rest stays; each account has its own", async () => {
  assert.equal(await s.appSettings(ada), null)
  assert.deepEqual(await s.changeAppSettings(ada, { theme: "NIGHT", "phone.haptics": true }, false), { settings: { theme: "NIGHT", "phone.haptics": true }, version: 1 })
  assert.deepEqual(await s.changeAppSettings(ada, { theme: "NORD" }, false), { settings: { theme: "NORD", "phone.haptics": true }, version: 2 })
  assert.deepEqual(await s.appSettings(ada), { settings: { theme: "NORD", "phone.haptics": true }, version: 2 })
  assert.equal(await s.appSettings(bo), null)
})

test("two devices at once both keep their change", async () => {
  await Promise.all(Array.from({ length: 12 }, (_, i) => s.changeAppSettings(bo, { [`setting${i}`]: i }, false)))
  const held = (await s.appSettings(bo))!
  assert.equal(Object.keys(held.settings).length, 12)
  assert.equal(held.version, 12)
})

test("replacing leaves nothing of the old, and forgetting leaves nothing", async () => {
  assert.deepEqual(await s.changeAppSettings(bo, { theme: "NIGHT" }, true), { settings: { theme: "NIGHT" }, version: 13 })
  await s.forgetAppSettings(bo)
  assert.equal(await s.appSettings(bo), null)
  assert.notEqual(await s.appSettings(ada), null)
})

test("what is not settings, or too much, is refused and changes nothing", async () => {
  for (const wrong of [null, "x", [1], { "a b": 1 }, { "": 1 }, Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`a${i}`, 1]))]) {
    assert.ok("error" in (await s.changeAppSettings(ada, wrong, false)))
  }
  const half = "x".repeat(s.MOST_BYTES / 2)
  await s.changeAppSettings(ada, { one: half }, true)
  assert.ok("error" in (await s.changeAppSettings(ada, { two: half }, false)), "bigger together than may be kept")
  assert.deepEqual(Object.keys((await s.appSettings(ada))!.settings), ["one"])
})

test("deleting the account deletes them", async () => {
  await db()`DELETE FROM users WHERE id = ${ada}`
  assert.equal(await s.appSettings(ada), null)
})
