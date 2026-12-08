/**
 * @description Seconds until a Payload token (a JWT) expires, from its `exp` claim; undefined when
 * it is not a JWT or has no `exp`. The signature is not checked, and need not be: this only bounds
 * how long the client keeps a body and refuses tokens that have already expired. The CMS verifies
 * the token on every request, including the conditional ones that reuse a kept body.
 */
export function tokenSecondsLeft(token: string, now = Date.now()): number | undefined {
	const payload = token.split('.')[1]
	if (payload === undefined) {
		return undefined
	}
	try {
		const base64 = payload.replaceAll('-', '+').replaceAll('_', '/')
		const claims: unknown = JSON.parse(atob(base64))
		const exp =
			typeof claims === 'object' && claims !== null && 'exp' in claims ? claims.exp : undefined
		return typeof exp === 'number' ? Math.floor(exp - now / 1000) : undefined
	} catch {
		return undefined
	}
}
