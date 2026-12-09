/**
 * @description Reducing a tag set to collection level by reading the tags themselves. No imports:
 * `payload-cache/remote` uses it in apps that have neither Payload nor the plugin's options.
 */

/** @description Tag kinds whose next segment is a collection (see `Tagger`). */
const COLLECTION_KINDS = new Set(['c', 'd', 'e', 'f', 'm', 'p', 'v'])

/**
 * @description The base (`prefix` or `prefix:namespace`) of a tag set: every read carries its
 * `<base>:all` tag. Undefined when the set has none, so its tags cannot be told apart.
 */
function baseOf(tags: Iterable<string>): string | undefined {
	for (const t of tags) {
		if (t.endsWith(':all')) {
			return t.slice(0, -':all'.length)
		}
	}
	return undefined
}

/** @description The kind and collection segment of a tag that depends on a collection. */
function parse(base: string, tag: string): undefined | { collection: string; kind: string } {
	if (!tag.startsWith(`${base}:`)) {
		return undefined
	}
	const [kind, collection] = tag.slice(base.length + 1).split(':')
	return kind !== undefined && COLLECTION_KINDS.has(kind) && collection !== undefined
		? { collection, kind }
		: undefined
}

/** @description The collection segment a tag depends on, or undefined for any other tag. */
export function collectionSegment(base: string, tag: string): string | undefined {
	return parse(base, tag)?.collection
}

/**
 * @description Reduce tags to the coarse set that still guarantees correctness: the collection and
 * scope tag of every collection any tag depends on (and its existence tag where a bare reference
 * was held: deleting a document that was never public sends only that), and every other tag (all,
 * global, signed-in, custom, hashed and foreign ones) as it is. Any write to one of those
 * collections then expires the entry, instead of only writes to the documents it showed. Tags
 * without an `all` tag are returned unchanged.
 */
export function coarseTags(tags: Iterable<string>): string[] {
	const list = [...tags]
	const base = baseOf(list)
	if (base === undefined) {
		return list
	}
	const out = new Set<string>()
	for (const t of list) {
		const parsed = parse(base, t)
		if (parsed === undefined) {
			out.add(t)
		} else {
			out.add(`${base}:c:${parsed.collection}`)
			out.add(`${base}:p:${parsed.collection}`)
			if (parsed.kind === 'e') {
				out.add(`${base}:e:${parsed.collection}`)
			}
		}
	}
	return [...out]
}

/**
 * @description Drop the tags a collection tag already covers: every public change to a collection
 * sends its collection tag, so document, value, field and membership tags of that collection add
 * nothing next to it. Scope and existence tags stay: some writes send only those.
 */
export function dedupeTags(tags: Iterable<string>): string[] {
	const list = [...tags]
	const base = baseOf(list)
	if (base === undefined) {
		return list
	}
	const whole = new Set<string>()
	for (const t of list) {
		const parsed = parse(base, t)
		if (parsed?.kind === 'c') {
			whole.add(parsed.collection)
		}
	}
	return list.filter((t) => {
		const parsed = parse(base, t)
		return parsed === undefined || 'cep'.includes(parsed.kind) || !whole.has(parsed.collection)
	})
}
