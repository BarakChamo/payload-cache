import { afterAll, beforeAll, expect, test } from 'vitest'

import type { TestPayload } from '../fixtures/payload.js'
import { startPayload } from '../fixtures/payload.js'

let t: TestPayload

beforeAll(async () => {
	t = await startPayload('smoke')
	await t.reset()
})

afterAll(async () => {
	await t.destroy()
})

// @lat: [[tests#Write scenarios#Creating and editing a published post emits tags]]
test('creating and editing a published post emits tags', async () => {
	const { payload, transport } = t
	const author = await payload.create({
		overrideAccess: true,
		collection: 'authors',
		data: { name: 'Ada', slug: 'ada' },
	})
	expect(transport.all.has(`pc:d:authors:${author.id}`)).toBe(true)
	transport.clear()

	const post = await payload.create({
		overrideAccess: true,
		collection: 'posts',
		data: { _status: 'published', author: author.id, slug: 'hello', title: 'Hello' },
	})
	expect(transport.all.has(`pc:d:posts:${post.id}`)).toBe(true)
	expect(transport.all.has('pc:m:posts')).toBe(true)
	transport.clear()

	await payload.update({
		overrideAccess: true,
		collection: 'posts',
		data: { views: 3 },
		id: post.id,
	})
	const tags = transport.all
	expect(tags.has(`pc:d:posts:${post.id}`)).toBe(true)
	expect(tags.has('pc:f:posts:views')).toBe(true)
	expect(tags.has('pc:m:posts')).toBe(false)
})
