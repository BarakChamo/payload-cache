import type { ReactNode } from 'react'

import { draftMode } from 'next/headers'
import Link from 'next/link'

import { RenderedAt } from '@/components/RenderedAt'
import { getHeader } from '@/lib/queries'

import './styles.css'

export const metadata = { title: 'payload-cache example' }

async function SiteHeader() {
  const header = await getHeader()
  return (
    <header>
      <Link href="/" className="site-name" data-testid="site-name">
        {header.siteName}
      </Link>
      <nav>
        {(header.nav ?? []).map((item) => (
          <Link key={item.id ?? item.url} href={item.url}>
            {item.label}
          </Link>
        ))}
      </nav>
      <RenderedAt id="header" at={Date.now()} />
    </header>
  )
}

/** Shown in draft mode (draft-mode requests are always rendered on demand). */
async function DraftBanner() {
  const { isEnabled } = await draftMode()
  if (!isEnabled) return null
  return (
    <div className="draft-banner" data-testid="draft-banner">
      Draft mode: you are seeing unpublished changes. <a href="/api/exit-preview">Exit</a>
    </div>
  )
}

export default function FrontendLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <DraftBanner />
        <SiteHeader />
        <main>{children}</main>
      </body>
    </html>
  )
}
