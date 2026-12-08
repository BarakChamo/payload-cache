import Link from 'next/link'
import type { ReactNode } from 'react'
import { Suspense } from 'react'

import { getViewer } from '@/lib/viewer'

import { signOut } from './actions'

import './styles.css'

export const metadata = { title: 'payload-cache streaming example' }

/** @description Who is signed in: request data, so it streams in its own `<Suspense>` (not cached). */
async function ViewerBar() {
	const viewer = await getViewer()
	if (!viewer) {
		return (
			<Link href="/login" data-testid="viewer">
				Sign in
			</Link>
		)
	}
	return (
		<form action={signOut}>
			<span data-testid="viewer">{viewer.name}</span> <button type="submit">Sign out</button>
		</form>
	)
}

export default function FrontendLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body>
				<header>
					<Link href="/" className="site-name">
						Streamly
					</Link>
					<Suspense fallback={null}>
						<ViewerBar />
					</Suspense>
				</header>
				<main>{children}</main>
			</body>
		</html>
	)
}
