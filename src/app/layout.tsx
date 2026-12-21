import type { Metadata } from "next"
import "./globals.css"

export const metadata: Metadata = {
  title: "Noctorium",
  description: "Accounts and listening statistics for Noctorium.",
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <footer className="muted" style={{ textAlign: "center", padding: "24px 0 32px" }}>
          <a href="https://noctorium.xyz/privacy">Privacy policy</a>
        </footer>
      </body>
    </html>
  )
}
