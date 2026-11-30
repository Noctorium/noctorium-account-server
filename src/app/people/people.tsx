"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import type { List, Person, Profile } from "@/lib/people"
import { Avatar } from "../dashboard/profile"

type You = { username: string; private: boolean; friends: number; followers: number; following: number }

async function ask(path: string, body?: object) {
  const reply = await fetch(path, body && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const said = await reply.json().catch(() => ({}))
  if (!reply.ok) throw new Error(said.error ?? "That did not work.")
  return said
}

/** What somebody is to you, in a word or two. */
const relation = (p: Person) => (p.friends ? "Friends" : p.followsYou ? "Follows you" : p.private ? "Private" : "")

export default function People({ you: before }: { you: You }) {
  const [you, setYou] = useState(before)
  const [query, setQuery] = useState("")
  const [list, setList] = useState<List>("friends")
  const [found, setFound] = useState<Person[] | null>(null)
  const [open, setOpen] = useState<Profile | null>(null)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(0)

  const load = useCallback(async () => {
    const mine = ++asked.current
    try {
      const said = await ask(query.trim().length >= 2 ? `/api/people?q=${encodeURIComponent(query)}` : `/api/people?list=${list}`)
      if (mine !== asked.current) return
      setError(null)
      setFound(said.people)
      if (said.you) setYou(said.you)
    } catch (e) {
      if (mine === asked.current) setError((e as Error).message)
    }
  }, [query, list])

  useEffect(() => {
    const timer = setTimeout(load, query ? 250 : 0)
    return () => clearTimeout(timer)
  }, [load, query])

  async function act(person: Person, action: "follow" | "unfollow" | "remove") {
    try {
      const { person: now } = await ask(`/api/people/${encodeURIComponent(person.username)}`, { action })
      setFound((all) => all?.map((p) => (p.username === now.username ? now : p)) ?? null)
      setOpen((o) => (o?.username === now.username ? now : o))
      setYou((await ask("/api/people")).you)
      setError(null)
    } catch (e) {
      setError((e as Error).message)
    }
  }

  const buttons = (p: Person) => (
    <>
      <button className={p.following ? "ghost" : "small"} type="button" onClick={() => act(p, p.following ? "unfollow" : "follow")}>
        {p.following ? "Following" : p.followsYou ? "Follow back" : "Follow"}
      </button>
      {p.followsYou && (
        <button className="link" type="button" onClick={() => act(p, "remove")}>Remove follower</button>
      )}
    </>
  )

  return (
    <>
      <p className="muted">
        You are <b>@{you.username}</b>, {you.private ? "private: only friends see the rest of your profile" : "public"}. Change either on{" "}
        <a href="/dashboard">your account</a>.
      </p>
      <label htmlFor="people-q">Search by username or name</label>
      <input id="people-q" type="search" autoComplete="off" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="@username" />
      {query.trim().length < 2 && (
        <div className="tabs" role="group" aria-label="Your people">
          {(["friends", "followers", "following"] as const).map((l) => (
            <button key={l} className="ghost" type="button" aria-pressed={list === l} onClick={() => setList(l)}>
              {l[0].toUpperCase() + l.slice(1)} {you[l]}
            </button>
          ))}
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {open && (
        <div className="card person-open">
          <div className="row">
            <span className="person"><Avatar url={open.avatarUrl} name={open.name} size={56} /><span><b>{open.name}</b><br /><span className="muted">@{open.username} {relation(open) && `· ${relation(open)}`}</span></span></span>
            <button className="link" type="button" onClick={() => setOpen(null)}>Close</button>
          </div>
          <p className="muted">
            {open.visible
              ? `${open.followers} followers · follows ${open.followed} · on Noctorium since ${new Date(open.joined!).toLocaleDateString(undefined, { month: "long", year: "numeric" })}`
              : "This account is private. Follow each other to be friends and see the rest."}
          </p>
        </div>
      )}
      {found?.length === 0 && <div className="empty">{query.trim().length >= 2 ? "Nobody by that name." : list === "friends" ? "No friends yet. Follow somebody; when they follow you back, they are here." : "Nobody yet."}</div>}
      <ul className="people">
        {found?.map((p) => (
          <li key={p.username}>
            <button className="person link" type="button" onClick={async () => setOpen((await ask(`/api/people/${encodeURIComponent(p.username)}`)).person)}>
              <Avatar url={p.avatarUrl} name={p.name} size={40} />
              <span><b>{p.name}</b><br /><span className="muted">@{p.username} {relation(p) && `· ${relation(p)}`}</span></span>
            </button>
            <span className="person-acts">{buttons(p)}</span>
          </li>
        ))}
      </ul>
    </>
  )
}
