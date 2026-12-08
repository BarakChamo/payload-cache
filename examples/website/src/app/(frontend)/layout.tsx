import { cacheLife } from 'next/cache'
import { draftMode } from 'next/headers'
import Link from 'next/link'
import type { ReactNode } from 'react'
import { Suspense } from 'react'

import { RenderedAt } from '@/components/RenderedAt'
import { getHeader } from '@/lib/queries'

import './styles.css'

export const metadata = { title: 'payload-cache example' }

async function SiteHeader() {
	'use cache'
	// Wraps a cached query: read.maxAge caps only the scope that reads, so keep this ≤ a day.
	cacheLife('days')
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

/**
 * @description DraftMode() is request data, so it renders in its own Suspense boundary (not
 * cached).
 */
async function DraftBanner() {
	const { isEnabled } = await draftMode()
	if (!isEnabled) {
		return null
	}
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
				<Suspense fallback={null}>
					<DraftBanner />
				</Suspense>
				<SiteHeader />
				<main>{children}</main>
			</body>
		</html>
	)
}
