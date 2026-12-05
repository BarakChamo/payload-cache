/**
 * @description The library's only access to environment variables. Safe where `process` doesn't
 * exist (edge and browser bundles), where every variable reads as unset.
 */
export function readEnv(name: string): string | undefined {
	return typeof process === 'undefined' ? undefined : process.env[name]
}

/** @description Whether a variable is set to `1` or `true`. */
export function envFlag(name: string): boolean {
	const value = readEnv(name)
	return value === '1' || value === 'true'
}

/** @description Whether this is a production build (`NODE_ENV=production`). */
export function isProduction(): boolean {
	return readEnv('NODE_ENV') === 'production'
}
