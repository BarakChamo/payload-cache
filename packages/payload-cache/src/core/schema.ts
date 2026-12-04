/**
 * Builds a compact, version-neutral index of a sanitized Payload config: for every collection
 * and global, the queryable field paths, which of them are localized and indexable, where
 * documents of other collections can appear in read results, and the locale fallback graph.
 *
 * Only structural properties that are identical in Payload 3 and 4 are read, so the same code
 * serves both. Field objects are typed structurally on purpose.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
export type AnyField = Record<string, any> & { type: string; name?: string }

export type FieldKind =
  | 'array'
  | 'blocks'
  | 'group'
  | 'join'
  | 'relationship'
  | 'richText'
  | 'scalar'
  | 'unstructured'
  | 'upload'

export interface PathInfo {
  /** Dot path as used in `where` clauses: `meta.slug`, `layout.title` (array/block indices removed). */
  path: string
  type: string
  kind: FieldKind
  /** True when the stored value is keyed by locale (the field or an ancestor is localized). */
  localized: boolean
  /** True when equality on this path yields a value tag (cheap, precise membership). */
  indexable: boolean
  hasMany: boolean
  relationTo?: string | string[]
  polymorphic: boolean
  virtual: boolean
}

export interface EntityInfo {
  kind: 'collection' | 'global'
  slug: string
  fields: AnyField[]
  paths: Map<string, PathInfo>
  /** True when any field is localized. Drives locale-scoped doc tags. */
  localized: boolean
  drafts: boolean
  trash: boolean
  defaultSort?: string
  /** Extra dependency declarations from `custom.cache.dependsOn` on fields or on the entity. */
  dependsOn: DependsOn[]
}

export type DependsOn = ((doc: Record<string, unknown>) => string[]) | string

export interface LocaleInfo {
  codes: string[]
  defaultLocale: string
  /** locale -> every locale whose effective value can be affected by a change in it (incl. itself). */
  dependents: Map<string, Set<string>>
}

export interface SchemaIndex {
  collections: Map<string, EntityInfo>
  globals: Map<string, EntityInfo>
  /** Block configs by slug, from `config.blocks` and every inline block definition found. */
  blocks: Map<string, AnyField & { fields: AnyField[]; slug: string }>
  locales: LocaleInfo | null
}

const SCALAR_INDEXABLE = new Set([
  'checkbox',
  'date',
  'email',
  'number',
  'radio',
  'select',
  'text',
])

const UNSTRUCTURED = new Set(['code', 'json', 'point', 'textarea'])

/** Fields that never carry stored data. */
const PRESENTATIONAL = new Set(['ui'])

export function fieldsOf(entity: any): AnyField[] {
  return (entity.flattenedFields ?? entity.fields ?? []) as AnyField[]
}

/** Resolve the block definitions of a blocks field, including `blockReferences` (slugs). */
export function blocksOf(field: AnyField, index: Pick<SchemaIndex, 'blocks'>): AnyField[] {
  const refs: unknown[] = field.blockReferences ?? field.blocks ?? []
  const out: AnyField[] = []
  for (const ref of refs) {
    if (typeof ref === 'string') {
      const b = index.blocks.get(ref)
      if (b) out.push(b)
    } else if (ref && typeof ref === 'object') {
      out.push(ref as AnyField)
    }
  }
  return out
}

function childFields(field: AnyField): AnyField[] {
  return (field.flattenedFields ?? field.fields ?? []) as AnyField[]
}

function collectBlocks(fields: AnyField[], into: SchemaIndex['blocks'], seen: Set<AnyField>): void {
  for (const field of fields) {
    if (seen.has(field)) continue
    seen.add(field)
    if (field.type === 'blocks') {
      for (const block of [...(field.blocks ?? []), ...(field.blockReferences ?? [])]) {
        if (block && typeof block === 'object' && typeof block.slug === 'string') {
          if (!into.has(block.slug)) into.set(block.slug, block)
          collectBlocks(childFields(block), into, seen)
        }
      }
    }
    if (field.type === 'richText') {
      for (const block of lexicalBlocks(field)) {
        if (!into.has(block.slug)) into.set(block.slug, block)
        collectBlocks(childFields(block), into, seen)
      }
    }
    const children = childFields(field)
    if (children.length && field.type !== 'blocks') collectBlocks(children, into, seen)
  }
}

/**
 * Best-effort discovery of the block definitions used by a Lexical field's BlocksFeature.
 * The location of these props is internal to @payloadcms/richtext-lexical, so every access is
 * defensive; unknown blocks are still walked heuristically by the result walker.
 */
export function lexicalBlocks(field: AnyField): Array<AnyField & { slug: string; fields: AnyField[] }> {
  const out: Array<AnyField & { slug: string; fields: AnyField[] }> = []
  try {
    const editorConfig = field.editor?.editorConfig
    const featureMap: Map<string, any> | undefined = editorConfig?.resolvedFeatureMap
    const blocksFeature = featureMap?.get?.('blocks')
    const props = blocksFeature?.sanitizedServerFeatureProps ?? blocksFeature?.serverFeatureProps
    for (const list of [props?.blocks, props?.inlineBlocks]) {
      if (!Array.isArray(list)) continue
      for (const block of list) {
        if (block && typeof block === 'object' && typeof block.slug === 'string') {
          out.push({ ...block, fields: block.flattenedFields ?? block.fields ?? [] })
        }
      }
    }
  } catch {
    // Internal shape changed; the walker falls back to heuristics.
  }
  return out
}

function indexPaths(
  fields: AnyField[],
  index: Pick<SchemaIndex, 'blocks'>,
  into: Map<string, PathInfo>,
  prefix = '',
  parentLocalized = false,
  dependsOn: DependsOn[] = [],
): void {
  for (const field of fields) {
    if (PRESENTATIONAL.has(field.type)) continue
    const deps = field.custom?.cache?.dependsOn
    if (Array.isArray(deps)) dependsOn.push(...deps)
    else if (deps) dependsOn.push(deps)

    // Unnamed containers (rows, collapsibles, unnamed tabs) are already flattened away in
    // `flattenedFields`, but configs passed as raw `fields` may still contain them.
    if (!field.name) {
      if (field.type === 'tabs') {
        for (const tab of field.tabs ?? []) {
          if (tab.name) {
            indexPaths(
              [{ ...tab, type: 'group' }],
              index,
              into,
              prefix,
              parentLocalized,
              dependsOn,
            )
          } else {
            indexPaths(tab.fields ?? [], index, into, prefix, parentLocalized, dependsOn)
          }
        }
      } else {
        indexPaths(childFields(field), index, into, prefix, parentLocalized, dependsOn)
      }
      continue
    }

    const path = prefix ? `${prefix}.${field.name}` : field.name
    const localized = parentLocalized || Boolean(field.localized)
    const relationTo = field.relationTo as string | string[] | undefined
    const polymorphic = Array.isArray(relationTo)
    const hasMany = Boolean(field.hasMany)
    const virtual = Boolean(field.virtual)

    let kind: FieldKind
    switch (field.type) {
      case 'array':
        kind = 'array'
        break
      case 'blocks':
        kind = 'blocks'
        break
      case 'group':
      case 'tab':
        kind = 'group'
        break
      case 'join':
        kind = 'join'
        break
      case 'relationship':
        kind = 'relationship'
        break
      case 'upload':
        kind = 'upload'
        break
      case 'richText':
        kind = 'richText'
        break
      default:
        kind = UNSTRUCTURED.has(field.type) ? 'unstructured' : 'scalar'
    }

    const indexable =
      !virtual &&
      ((kind === 'scalar' && SCALAR_INDEXABLE.has(field.type)) ||
        ((kind === 'relationship' || kind === 'upload') && !polymorphic))

    into.set(path, {
      hasMany,
      indexable,
      kind,
      localized,
      path,
      polymorphic,
      relationTo,
      type: field.type,
      virtual,
    })

    if (kind === 'group' || kind === 'array') {
      indexPaths(childFields(field), index, into, path, localized, dependsOn)
    } else if (kind === 'blocks') {
      // `blockType` is queryable on blocks rows.
      into.set(`${path}.blockType`, {
        hasMany: false,
        indexable: true,
        kind: 'scalar',
        localized,
        path: `${path}.blockType`,
        polymorphic: false,
        type: 'text',
        virtual: false,
      })
      for (const block of blocksOf(field, index)) {
        indexPaths(childFields(block), index, into, path, localized, dependsOn)
      }
    }
  }
}

function buildEntity(
  kind: 'collection' | 'global',
  entity: AnyField & { slug: string },
  index: Pick<SchemaIndex, 'blocks'>,
): EntityInfo {
  const fields = fieldsOf(entity)
  const paths = new Map<string, PathInfo>()
  const dependsOn: DependsOn[] = []
  const entityDeps = entity.custom?.cache?.dependsOn
  if (Array.isArray(entityDeps)) dependsOn.push(...entityDeps)
  else if (entityDeps) dependsOn.push(entityDeps)

  if (kind === 'collection') {
    paths.set('id', {
      hasMany: false,
      indexable: true,
      kind: 'scalar',
      localized: false,
      path: 'id',
      polymorphic: false,
      type: 'text',
      virtual: false,
    })
  }
  indexPaths(fields, index, paths, '', false, dependsOn)

  let localized = false
  for (const info of paths.values()) {
    if (info.localized) {
      localized = true
      break
    }
  }

  const versions = entity.versions
  const drafts = Boolean(versions && typeof versions === 'object' && versions.drafts)
  const defaultSort = typeof entity.defaultSort === 'string' ? entity.defaultSort : undefined

  return {
    defaultSort,
    dependsOn,
    drafts,
    fields,
    kind,
    localized,
    paths,
    slug: entity.slug,
    trash: Boolean(entity.trash),
  }
}

function buildLocales(localization: any): LocaleInfo | null {
  if (!localization || !Array.isArray(localization.locales) || localization.locales.length === 0) {
    return null
  }
  const locales: Array<{ code: string; fallbackLocale?: string | string[] }> =
    localization.locales.map((l: any) => (typeof l === 'string' ? { code: l } : l))
  const codes = locales.map((l) => l.code)
  const defaultLocale: string = localization.defaultLocale ?? codes[0]
  const fallbackEnabled = localization.fallback !== false

  // fallsBackTo[x] = locales x reads from when its own value is empty (direct edges).
  const fallsBackTo = new Map<string, string[]>()
  for (const l of locales) {
    const explicit = l.fallbackLocale
    const targets = explicit
      ? Array.isArray(explicit)
        ? explicit
        : [explicit]
      : fallbackEnabled && l.code !== defaultLocale
        ? [defaultLocale]
        : []
    fallsBackTo.set(
      l.code,
      targets.filter((t) => t !== l.code && codes.includes(t)),
    )
  }

  // dependents[y] = every x whose fallback chain (transitively) reaches y, plus y itself.
  const dependents = new Map<string, Set<string>>()
  for (const code of codes) dependents.set(code, new Set([code]))
  for (const start of codes) {
    const visited = new Set<string>()
    const stack = [...(fallsBackTo.get(start) ?? [])]
    while (stack.length) {
      const next = stack.pop()!
      if (visited.has(next)) continue
      visited.add(next)
      dependents.get(next)?.add(start)
      stack.push(...(fallsBackTo.get(next) ?? []))
    }
  }

  return { codes, defaultLocale, dependents }
}

const cache = new WeakMap<object, SchemaIndex>()

/**
 * Build (once per config object) the schema index for a sanitized Payload config.
 * Collections created by Payload itself (preferences, migrations, locked documents, jobs,
 * key-value store) are included; plugin options decide whether hooks are attached to them.
 */
export function getSchemaIndex(config: any): SchemaIndex {
  const hit = cache.get(config)
  if (hit) return hit

  const index: SchemaIndex = {
    blocks: new Map(),
    collections: new Map(),
    globals: new Map(),
    locales: buildLocales(config.localization),
  }

  for (const block of config.blocks ?? []) {
    if (block && typeof block.slug === 'string') index.blocks.set(block.slug, block)
  }
  const seen = new Set<AnyField>()
  for (const entity of [...(config.collections ?? []), ...(config.globals ?? [])]) {
    collectBlocks(fieldsOf(entity), index.blocks, seen)
  }

  for (const collection of config.collections ?? []) {
    index.collections.set(collection.slug, buildEntity('collection', collection, index))
  }
  for (const global of config.globals ?? []) {
    index.globals.set(global.slug, buildEntity('global', global, index))
  }

  cache.set(config, index)
  return index
}

/**
 * Resolve a `where`/`sort` path against a collection, following relationships.
 * Returns the chain of (collection, path) segments the path touches, e.g. `author.name` on
 * posts -> [{ posts, 'author' }, { authors, 'name' }].
 */
export function resolvePath(
  index: SchemaIndex,
  collection: string,
  rawPath: string,
): Array<{ collection: string; info?: PathInfo; path: string }> {
  const segments = rawPath.split('.').filter((s) => s !== '' && !/^\d+$/.test(s))
  const out: Array<{ collection: string; info?: PathInfo; path: string }> = []

  let entity = index.collections.get(collection)
  let current = collection
  let prefix = ''
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!
    const candidate = prefix ? `${prefix}.${seg}` : seg
    const info = entity?.paths.get(candidate)
    if (!entity || !info) {
      // Unknown segment (json sub-path, polymorphic `.value`/`.relationTo`, locale keys…):
      // attribute the whole remainder to the longest known prefix.
      out.push({ collection: current, info: prefix ? entity?.paths.get(prefix) : undefined, path: prefix || candidate })
      return dedupe(out)
    }
    const isLast = i === segments.length - 1
    if (
      !isLast &&
      (info.kind === 'relationship' || info.kind === 'upload') &&
      typeof info.relationTo === 'string'
    ) {
      // Traverse into the related collection.
      out.push({ collection: current, info, path: candidate })
      current = info.relationTo
      entity = index.collections.get(current)
      prefix = ''
      continue
    }
    if (!isLast && (info.kind === 'relationship' || info.kind === 'upload') && info.polymorphic) {
      // `field.value` / `field.relationTo` on polymorphic relationships.
      out.push({ collection: current, info, path: candidate })
      return dedupe(out)
    }
    prefix = candidate
    if (isLast) out.push({ collection: current, info, path: candidate })
  }
  if (out.length === 0) out.push({ collection: current, path: rawPath })
  return dedupe(out)
}

function dedupe<T extends { collection: string; path: string }>(list: T[]): T[] {
  const seen = new Set<string>()
  return list.filter((x) => {
    const k = `${x.collection}\u0000${x.path}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}
