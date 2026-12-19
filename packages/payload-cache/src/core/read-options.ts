import { readEnv } from './env.js'
import { isNonEmptyString } from './guards.js'
import type {
	HttpCacheOptions,
	LocalApiCacheOptions,
	PayloadCacheOptions,
	PluginReadOptions,
	ReadCacheOptions,
} from './options.js'

/** @description Default for `read.maxAge`: one day. */
const DEFAULT_MAX_AGE = 86_400

/** @description `read.maxAge` as seconds, or null when it is `false`. */
export function resolveMaxAge(value: unknown): null | number {
	if (value === false) {
		return null
	}
	return typeof value === 'number' && value > 0 ? value : DEFAULT_MAX_AGE
}

/** @description The lower of a lifetime and the cap; a missing lifetime (forever) becomes the cap. */
export function capLifetime(
	seconds: false | number | undefined,
	cap: null | number,
): false | number {
	if (cap === null) {
		return seconds ?? false
	}
	return typeof seconds === 'number' ? Math.min(seconds, cap) : cap
}

/**
 * @description Whether `read.users` is on anywhere: then every write also expires its collection's
 * or global's signed-in tag, which signed-in reads carry for every collection they touch (populated
 * ones included), whatever those collections' own settings.
 */
export function usesSignedInReads(options: PayloadCacheOptions): boolean {
	const entities = [
		...Object.values(options.collections ?? {}),
		...Object.values(options.globals ?? {}),
	]
	return (
		options.read?.users === true ||
		entities.some((e) => typeof e === 'object' && e.read?.users === true)
	)
}

export interface ResolvedReadOptions {
	tag: boolean
	http:
		| null
		| (Required<Omit<HttpCacheOptions, 'headers'>> & {
				headers: { cacheControl: string; tags: string }
		  })
	localApi: null | Required<LocalApiCacheOptions>
	users: boolean
}

/** @description `read.http` with its defaults, lifetimes capped by `read.maxAge`. */
function resolveHttp(
	opts: HttpCacheOptions,
	cap: null | number | undefined,
	onVercel: boolean,
): NonNullable<ResolvedReadOptions['http']> {
	const maxAge = Math.min(opts.maxAge ?? 86_400, cap ?? Infinity)
	return {
		// No purge reaches a client: never longer than the CDN keeps it.
		clientMaxAge: Math.min(opts.clientMaxAge ?? 0, maxAge),
		clientStaleWhileRevalidate: opts.clientStaleWhileRevalidate ?? 0,
		headers: {
			cacheControl:
				opts.headers?.cacheControl ?? (onVercel ? 'Vercel-CDN-Cache-Control' : 'CDN-Cache-Control'),
			tags: opts.headers?.tags ?? (onVercel ? 'Vercel-Cache-Tag' : 'Cache-Tag'),
		},
		maxAge,
		staleWhileRevalidate: opts.staleWhileRevalidate ?? 604_800,
	}
}

/**
 * @description Merge the plugin-wide `read` option with an entity's own. Each key is resolved separately:
 * the entity's value wins when set.
 */
export function resolveReadOptions(
	global: PluginReadOptions | undefined,
	entity: ReadCacheOptions | undefined,
	env?: { onVercel: boolean },
): ResolvedReadOptions {
	const cap = resolveMaxAge(global?.maxAge)
	const onVercel = env?.onVercel ?? isNonEmptyString(readEnv('VERCEL'))
	const pick = <K extends keyof ReadCacheOptions>(key: K): ReadCacheOptions[K] =>
		entity?.[key] ?? global?.[key]
	const http = pick('http')
	const localApi = pick('localApi')
	const localApiOn = Boolean(localApi)
	return {
		http:
			http === undefined || http === false
				? null
				: resolveHttp(http === true ? {} : http, cap, onVercel),
		localApi: localApiOn
			? {
					revalidate: capLifetime(
						(typeof localApi === 'object' ? localApi.revalidate : undefined) ?? false,
						cap,
					),
				}
			: null,
		tag: Boolean(pick('tag')) || localApiOn,
		users: Boolean(pick('users')),
	}
}
