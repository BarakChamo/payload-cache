import Link from 'next/link'
import type { ReactNode } from 'react'
import { Suspense } from 'react'

import { signIn, signOut } from '@/app/actions'
import { getViewer } from '@/lib/cms'

import './styles.css'

export const metadata = { title: 'Streaming (payload-cache example)' }

/** @description Who is signed in: read per request, so it streams in its own Suspense boundary. */
async function Account() {
	const viewer = await getViewer()
	if (viewer) {
		return (
			<form action={signOut} data-form="sign-out">
				<span data-testid="viewer">{viewer.email}</span>
				<button type="submit">Sign out</button>
			</form>
		)
	}
	return (
		<form action={signIn} data-form="sign-in">
			<input name="email" type="email" placeholder="alice@example.com" required />
			<input name="password" type="password" placeholder="password" required />
			<button type="submit">Sign in</button>
		</form>
	)
}

export default function RootLayout({ children }: { children: ReactNode }) {
	return (
		<html lang="en">
			<body>
				<header>
					<Link href="/">Streaming</Link>
					<Suspense fallback={null}>
						<Account />
					</Suspense>
				</header>
				<main>{children}</main>
			</body>
		</html>
	)
}
