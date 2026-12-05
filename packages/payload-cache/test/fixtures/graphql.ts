/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * @description A stand-in for Payload's `GRAPHQL_POST` (from `@payloadcms/next/routes`) that the tests can
 * point at one Payload instance. It does what Payload's handler does: build a PayloadRequest,
 * then let graphql-http execute the request against Payload's schema (GET or POST).
 */
import { configToSchema } from '@payloadcms/graphql'
import { createHandler } from 'graphql-http/lib/use/fetch'
import * as payloadModule from 'payload'

const schemas = new WeakMap<object, ReturnType<typeof configToSchema>>()

export function graphqlHandler(payloadInstanceCacheKey: string) {
	return (config: any) =>
		async (request: Request): Promise<Response> => {
			// Payload 3: createPayloadRequest({ request }); Payload 4: createPayloadRequestFromWebRequest.
			const fromWeb =
				(payloadModule as any).createPayloadRequestFromWebRequest ??
				(payloadModule as any).createPayloadRequest
			const req = await fromWeb({ config, payloadInstanceCacheKey, request })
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
				validationRules: (_: unknown, args: any, defaultRules: any) =>
					defaultRules.concat(validationRules(args)),
			} as any)(request)
		}
}
