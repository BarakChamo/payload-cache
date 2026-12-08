import type { SanitizedConfig } from 'payload'

/**
 * @description Request headers that never reach Payload: credentials, and the admin's method
 * override.
 */
const STRIPPED_HEADERS = ['authorization', 'cookie', 'x-payload-http-method-override']

/** @description Path segments under a collection that are not document IDs. */
const RESERVED = new Set([
	'access',
	'distinct',
	'forgot-password',
	'init',
	'login',
	'logout',
	'me',
	'refresh-token',
	'unlock',
	'versions',
])

const GRAPHQL_PARAMS = new Set(['operationName', 'query', 'variables'])

const isInteger = (value: string) => /^\d+$/u.test(value)

/** @description The request without credentials, as a GET. */
export function anonymousRequest(request: Request): Request {
	const headers = new Headers(request.headers)
	for (const name of STRIPPED_HEADERS) {
		headers.delete(name)
	}
	return new Request(request.url, { headers, method: 'GET' })
}

/**
 * @description The request as a GET carrying the caller's credentials (`createApiRoute`), without the admin's
 * method override.
 */
/** @description Why a path answers 404, for `X-Payload-Cache` (the body stays a plain 404). */
export function notServed(
	target: null | undefined | { kind: string; slug: string },
	perCaller: boolean,
): string {
	const needs = perCaller ? 'read.http or read.users' : 'read.http'
	return target ? `${target.kind} ${target.slug} has no ${needs}` : 'no such collection or global'
}

export function callerRequest(request: Request): Request {
	const headers = new Headers(request.headers)
	headers.delete('x-payload-http-method-override')
	return new Request(request.url, { headers, method: 'GET' })
}

export function checkRestQuery(
	params: URLSearchParams,
	limits: { allowed: ReadonlySet<string>; maxDepth: number; maxLimit: number },
): null | string {
	for (const key of new Set(params.keys())) {
		const [name = ''] = key.split('[')
		if (!limits.allowed.has(name)) {
			return `Unsupported query parameter "${name}". Allowed: ${[...limits.allowed].join(', ')}`
		}
	}
	const depth = params.get('depth')
	if (
		depth !== null &&
		!(isInteger(depth) && Number(depth) >= 0 && Number(depth) <= limits.maxDepth)
	) {
		return `depth must be between 0 and ${limits.maxDepth}`
	}
	const limit = params.get('limit')
	if (
		limit !== null &&
		!(isInteger(limit) && Number(limit) >= 1 && Number(limit) <= limits.maxLimit)
	) {
		return `limit must be between 1 and ${limits.maxLimit}`
	}
	if (params.get('pagination') === 'false') {
		return `pagination=false is not supported; page through results with limit (at most ${limits.maxLimit}) and page`
	}
	return null
}

export function checkGraphqlQuery(params: URLSearchParams): null | string {
	for (const key of new Set(params.keys())) {
		if (!GRAPHQL_PARAMS.has(key)) {
			return `Unsupported query parameter "${key}". Allowed: query, variables, operationName`
		}
	}
	if ((params.get('query') ?? '') === '') {
		return 'Missing the query parameter'
	}
	const variables = params.get('variables')
	if (variables !== null) {
		try {
			JSON.parse(variables)
		} catch {
			return 'variables must be JSON'
		}
	}
	return null
}

export function graphqlErrors(body: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(body)
		const errors =
			typeof parsed === 'object' && parsed !== null && 'errors' in parsed
				? parsed.errors
				: undefined
		return Array.isArray(errors) && errors.length > 0
			? 'the GraphQL response has errors'
			: undefined
	} catch {
		return 'the GraphQL response is not JSON'
	}
}

export function resolveTarget(
	config: SanitizedConfig,
	segments: string[],
): null | { kind: 'collection' | 'global'; slug: string } {
	const [first, second, ...rest] = segments
	if (first === undefined || first === '' || rest.length > 0) {
		return null
	}
	if (first === 'globals') {
		const found = config.globals.some((g) => g.slug === second)
		return found && second !== undefined && second !== '' ? { kind: 'global', slug: second } : null
	}
	if (!config.collections.some((c) => c.slug === first)) {
		return null
	}
	if (second !== undefined && second !== 'count' && RESERVED.has(second)) {
		return null
	}
	return { kind: 'collection', slug: first }
}
