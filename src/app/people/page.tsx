import { cookies } from "next/headers"
import { redirect } from "next/navigation"
import { standing } from "@/lib/people"
import { SESSION_COOKIE, readToken } from "@/lib/session"
import Brand from "../brand"
import People from "./people"

export const dynamic = "force-dynamic"

export default async function Page() {
  const session = await readToken((await cookies()).get(SESSION_COOKIE)?.value)
  if (!session) redirect("/login?next=/people")
  return (
    <main className="wrap">
      <div className="row">
        <Brand />
        <a href="/dashboard">Your account</a>
      </div>
      <h1>People</h1>
      <p className="lede">Find people on Noctorium and follow them. When somebody follows you back, you are friends.</p>
      <People you={await standing(session.userId)} />
    </main>
  )
}
