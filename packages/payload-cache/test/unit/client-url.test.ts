/** @description The admin panel's endpoint URLs follow the Next.js `basePath`. */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { endpointURL } from '../../src/client/index.js'

afterEach(() => {
	vi.unstubAllEnvs()
})

describe('CachePanel endpoints', () => {
	// @lat: [[tests#Plugin wiring#The panel calls endpoints under the Next.js basePath]]
	it('prefixes NEXT_BASE_PATH and leaves the URL alone without it', () => {
		vi.stubEnv('NEXT_BASE_PATH', '')
		expect(endpointURL('/api', '/payload-cache/status')).toBe('/api/payload-cache/status')
		vi.stubEnv('NEXT_BASE_PATH', '/admin')
		expect(endpointURL('/api', '/payload-cache/status')).toBe('/admin/api/payload-cache/status')
		expect(endpointURL('/cms-api', '/payload-cache/purge')).toBe(
			'/admin/cms-api/payload-cache/purge',
		)
	})
})
