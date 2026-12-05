/**
 * @description Structural access to the field, block and entity configs of a sanitized Payload
 * config. Payload 3 and 4 type these differently, so only the properties both share are read, and
 * every value is narrowed before use.
 */
import { arrayOf, isNonEmptyString, isRecord } from './guards.js'

/** @description A field config. */
export type AnyField = Record<string, unknown> & { type: string; name?: string }

/** @description A config identified by its slug: a block, collection or global. */
export type SluggedConfig = Record<string, unknown> & { slug: string }

/** @description Block configs by slug. */
export type BlockIndex = Map<string, SluggedConfig>

export type DependsOn = ((doc: Record<string, unknown>) => string[]) | string

function isField(value: unknown): value is AnyField {
	return (
		isRecord(value) &&
		typeof value.type === 'string' &&
		(value.name === undefined || typeof value.name === 'string')
	)
}

export function isSluggedConfig(value: unknown): value is SluggedConfig {
	return isRecord(value) && typeof value.slug === 'string'
}

function isDependsOn(value: unknown): value is DependsOn {
	return typeof value === 'string' || typeof value === 'function'
}

const childCache = new WeakMap<object, AnyField[]>()

/**
 * @description A node's child fields: `flattenedFields` when sanitized, raw `fields` otherwise.
 * Cached per node, like the schema index itself: result walkers ask for them on every value.
 */
export function childFields(node: Record<string, unknown>): AnyField[] {
	const hit = childCache.get(node)
	if (hit) {
		return hit
	}
	const children = arrayOf(node.flattenedFields ?? node.fields).filter((f) => isField(f))
	childCache.set(node, children)
	return children
}

/** @description A named tab is stored like a group. */
function tabAsGroup(tab: Record<string, unknown>): AnyField[] {
	const group = { ...tab, type: 'group' }
	return isField(group) ? [group] : []
}

/**
 * @description The field lists inside an unnamed container (row, collapsible, unnamed tabs).
 * `flattenedFields` already flattens them away, but configs passed as raw `fields` may still hold
 * them.
 */
export function unnamedChildren(field: AnyField): AnyField[][] {
	if (field.type !== 'tabs') {
		return [childFields(field)]
	}
	return arrayOf(field.tabs)
		.filter((tab) => isRecord(tab))
		.map((tab) =>
			isNonEmptyString(tab.name) ? tabAsGroup(tab) : arrayOf(tab.fields).filter((f) => isField(f)),
		)
}

/**
 * @description Resolve the block definitions of a blocks field, including `blockReferences`
 * (slugs).
 */
export function blocksOf(
	field: AnyField,
	index: { blocks: BlockIndex },
): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = []
	for (const ref of arrayOf(field.blockReferences ?? field.blocks)) {
		if (typeof ref === 'string') {
			const b = index.blocks.get(ref)
			if (b) {
				out.push(b)
			}
		} else if (isRecord(ref)) {
			out.push(ref)
		}
	}
	return out
}

/** @description Call `obj.method(...args)` when it is a function. */
function invoke(obj: unknown, method: string, args: unknown[]): unknown {
	const fn = isRecord(obj) ? obj[method] : undefined
	return typeof fn === 'function' ? Reflect.apply(fn, obj, args) : undefined
}

/**
 * @description Best-effort discovery of the block definitions used by a Lexical field's BlocksFeature.
 * The location of these props is internal to @payloadcms/richtext-lexical, so every access is
 * defensive; unknown blocks are still walked heuristically by the result walker.
 */
function lexicalBlocks(field: AnyField): SluggedConfig[] {
	const out: SluggedConfig[] = []
	try {
		const editor = field.editor
		const editorConfig = isRecord(editor) ? editor.editorConfig : undefined
		const featureMap = isRecord(editorConfig) ? editorConfig.resolvedFeatureMap : undefined
		const blocksFeature = invoke(featureMap, 'get', ['blocks'])
		const props = isRecord(blocksFeature)
			? (blocksFeature.sanitizedServerFeatureProps ?? blocksFeature.serverFeatureProps)
			: undefined
		const lists = isRecord(props) ? [props.blocks, props.inlineBlocks] : []
		for (const list of lists) {
			for (const block of arrayOf(list)) {
				if (isSluggedConfig(block)) {
					out.push({ ...block, fields: block.flattenedFields ?? block.fields ?? [] })
				}
			}
		}
	} catch {
		// Internal shape changed; the walker falls back to heuristics.
	}
	return out
}

/** @description Block configs a field defines inline (blocks field) or through Lexical. */
function blocksDefinedBy(field: AnyField): SluggedConfig[] {
	if (field.type === 'blocks') {
		return [...arrayOf(field.blocks), ...arrayOf(field.blockReferences)].filter((b) =>
			isSluggedConfig(b),
		)
	}
	if (field.type === 'richText') {
		return lexicalBlocks(field)
	}
	return []
}

/** @description Record every block definition found in `fields`, at any depth. */
export function collectBlocks(fields: AnyField[], into: BlockIndex, seen: Set<object>): void {
	for (const field of fields) {
		if (!seen.has(field)) {
			seen.add(field)
			for (const block of blocksDefinedBy(field)) {
				if (!into.has(block.slug)) {
					into.set(block.slug, block)
				}
				collectBlocks(childFields(block), into, seen)
			}
			const children = childFields(field)
			if (children.length > 0 && field.type !== 'blocks') {
				collectBlocks(children, into, seen)
			}
		}
	}
}

/** @description Append the `custom.cache.dependsOn` declarations of a field or entity config. */
export function addDependsOn(into: DependsOn[], node: Record<string, unknown>): void {
	const custom = node.custom
	const cache = isRecord(custom) ? custom.cache : undefined
	const deps = isRecord(cache) ? cache.dependsOn : undefined
	if (Array.isArray(deps)) {
		into.push(...deps.filter((d) => isDependsOn(d)))
	} else if (isDependsOn(deps) && deps !== '') {
		into.push(deps)
	}
}
