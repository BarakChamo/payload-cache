/**
 * @description A stand-in for Payload's `GRAPHQL_POST` (from `@payloadcms/next/routes`) that the tests can
 * point at one Payload instance. It does what Payload's handler does: build a PayloadRequest,
 * then let graphql-http execute the request against Payload's schema (GET or POST).
 */
import { configToSchema } from '@payloadcms/graphql'
import { createHandler } from 'graphql-http/lib/use/fetch'
import type { Payload, SanitizedConfig } from 'payload'

type Built = ReturnType<typeof configToSchema>
type Rule = ReturnType<Built['validationRules']>[number]
type ValidationArgs = Parameters<Built['validationRules']>[0]

interface RequestParams {
	config: SanitizedConfig
	payloadInstanceCacheKey: string
	request: Request
}

/** @description The slice of a `PayloadRequest` that the handler reads. */
interface PayloadRequestLike {
	payload: Payload
}

function isPayloadRequest(value: unknown): value is PayloadRequestLike {
	return typeof value === 'object' && value !== null && 'payload' in value
}

// Payload 3 exports createPayloadRequest({ request }); Payload 4 exports createPayloadRequestFromWebRequest.
// A namespace import is not allowed, so load the module dynamically and look the function up by name.
async function createRequest(params: RequestParams): Promise<PayloadRequestLike> {
	const payloadModule: Record<string, unknown> = await import('payload')
	const fn = payloadModule.createPayloadRequestFromWebRequest ?? payloadModule.createPayloadRequest
	if (typeof fn !== 'function') {
		throw new TypeError('payload exports no createPayloadRequest function')
	}
	const req: unknown = await Reflect.apply(fn, undefined, [params])
	if (!isPayloadRequest(req)) {
		throw new TypeError('createPayloadRequest returned no request')
	}
	return req
}

const schemas = new WeakMap<object, Built>()

export function graphqlHandler(payloadInstanceCacheKey: string) {
	return (config: SanitizedConfig) =>
		async (request: Request): Promise<Response> => {
			const req = await createRequest({ config, payloadInstanceCacheKey, request })
			const sanitized = req.payload.config
			let built = schemas.get(sanitized)
			if (!built) {
				built = configToSchema(sanitized)
				schemas.set(sanitized, built)
			}
			const { schema, validationRules } = built
			return createHandler({
				context: { headers: {}, req },
				schema,
				validationRules: (_: unknown, args: ValidationArgs, defaultRules: readonly Rule[]) => [
					...defaultRules,
					...validationRules(args),
				],
			})(request)
		}
}
