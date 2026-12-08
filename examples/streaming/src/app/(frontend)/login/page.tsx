import { Suspense } from 'react'

import { signIn } from '../actions'

/** @description Reads the query string, so it renders per request in its own `<Suspense>`. */
async function Failed({ searchParams }: { searchParams: PageProps<'/login'>['searchParams'] }) {
	const { failed } = await searchParams
	return failed === undefined ? null : <p role="alert">Wrong email or password.</p>
}

export default function LoginPage({ searchParams }: PageProps<'/login'>) {
	return (
		<>
			<h1>Sign in</h1>
			<Suspense fallback={null}>
				<Failed searchParams={searchParams} />
			</Suspense>
			<form action={signIn} className="login">
				<label>
					Email <input name="email" type="email" required defaultValue="alice@example.com" />
				</label>
				<label>
					Password <input name="password" type="password" required defaultValue="password" />
				</label>
				<button type="submit">Sign in</button>
			</form>
			<p>Seeded viewers: alice@example.com and bob@example.com, password &quot;password&quot;.</p>
		</>
	)
}
