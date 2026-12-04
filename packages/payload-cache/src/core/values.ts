import type { AnyField, EntityInfo, SchemaIndex } from './schema.js'

import { stableStringify } from './hash.js'
import { blocksOf } from './schema.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Normalize a stored or queried value to the string that value tags are built from.
 * Equal values in different representations (number vs numeric string id, populated vs
 * unpopulated relationship, Date vs ISO string) normalize to the same string.
 */
export function normalizeValue(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (value instanceof Date) return value.toISOString()
  switch (typeof value) {
    case 'string':
      return value
    case 'number':
    case 'bigint':
    case 'boolean':
      return String(value)
    case 'object': {
      const obj = value as Record<string, unknown>
      if ('relationTo' in obj && 'value' in obj && typeof obj.relationTo === 'string') {
        return `${obj.relationTo}:${normalizeValue(obj.value)}`
      }
      if ('id' in obj && (typeof obj.id === 'string' || typeof obj.id === 'number')) {
        return String(obj.id)
      }
      return stableStringify(obj)
    }
    default:
      return String(value)
  }
}

export function isPlainObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !(value instanceof Date)
}

/** True when `value` looks like `{ [locale]: … }` for the configured locales. */
export function isLocaleMap(value: unknown, index: SchemaIndex): value is Record<string, unknown> {
  if (!index.locales || !isPlainObject(value)) return false
  const keys = Object.keys(value)
  if (keys.length === 0) return true
  return keys.every((k) => index.locales!.codes.includes(k))
}

export interface Leaf {
  path: string
  /** Locale the leaf belongs to, or null when the stored value is not localized. */
  locale: null | string
  /** Normalized values for equality matching (only for indexable paths). */
  values: Set<string>
  /** Digest of the raw value(s), used to detect any change. */
  digest: string[]
  indexable: boolean
  localized: boolean
}

export type Leaves = Map<string, Leaf>

const leafKey = (path: string, locale: null | string) => `${path}\u0000${locale ?? ''}`

/**
 * Flatten a depth-0, `locale: 'all'` document into one leaf per (queryable path, locale),
 * mirroring the paths `where` clauses use (array and block indices removed).
 */
export function flattenDocument(entity: EntityInfo, doc: Record<string, any>, index: SchemaIndex): Leaves {
  const leaves: Leaves = new Map()

  const add = (path: string, locale: null | string, raw: unknown) => {
    const info = entity.paths.get(path)
    const indexable = info?.indexable ?? false
    const localized = locale !== null
    const key = leafKey(path, locale)
    let leaf = leaves.get(key)
    if (!leaf) {
      leaf = { digest: [], indexable, locale, localized, path, values: new Set() }
      leaves.set(key, leaf)
    }
    leaf.digest.push(stableStringify(raw))
    if (indexable) {
      if (Array.isArray(raw)) {
        if (raw.length === 0) leaf.values.add('null')
        for (const item of raw) leaf.values.add(normalizeValue(item))
      } else {
        leaf.values.add(normalizeValue(raw))
      }
    }
  }

  const walk = (fields: AnyField[], obj: Record<string, any> | undefined, prefix: string, locale: null | string, inLocalized: boolean) => {
    for (const field of fields) {
      if (field.type === 'ui' || field.type === 'join' || field.virtual) continue
      if (!field.name) {
        if (field.type === 'tabs') {
          for (const tab of field.tabs ?? []) {
            if (tab.name) walk([{ ...tab, type: 'group' }], obj, prefix, locale, inLocalized)
            else walk(tab.fields ?? [], obj, prefix, locale, inLocalized)
          }
        } else {
          walk(field.flattenedFields ?? field.fields ?? [], obj, prefix, locale, inLocalized)
        }
        continue
      }
      const path = prefix ? `${prefix}.${field.name}` : field.name
      const raw = obj?.[field.name]
      if (field.localized && !inLocalized && index.locales && isLocaleMap(raw, index)) {
        for (const code of index.locales.codes) {
          walkValue(field, raw[code], path, code, true)
        }
      } else {
        walkValue(field, raw, path, locale, inLocalized || Boolean(field.localized))
      }
    }
  }

  const walkValue = (field: AnyField, raw: unknown, path: string, locale: null | string, inLocalized: boolean) => {
    const children: AnyField[] = field.flattenedFields ?? field.fields ?? []
    switch (field.type) {
      case 'group':
      case 'tab':
        walk(children, isPlainObject(raw) ? raw : undefined, path, locale, inLocalized)
        return
      case 'array': {
        const rows = Array.isArray(raw) ? raw : []
        // Record the row count so adding/removing rows is detected even without child changes.
        add(path, locale, rows.length)
        for (const row of rows) walk(children, isPlainObject(row) ? row : undefined, path, locale, inLocalized)
        if (rows.length === 0) walk(children, undefined, path, locale, inLocalized)
        return
      }
      case 'blocks': {
        const rows = Array.isArray(raw) ? raw : []
        add(path, locale, rows.length)
        const types: string[] = []
        for (const row of rows) {
          if (!isPlainObject(row)) continue
          types.push(String(row.blockType))
          const block = blocksOf(field, index).find((b) => b.slug === row.blockType) ?? index.blocks.get(row.blockType)
          if (block) walk(block.flattenedFields ?? block.fields ?? [], row, path, locale, inLocalized)
          else add(`${path}.~unknown`, locale, row)
        }
        add(`${path}.blockType`, locale, types)
        return
      }
      default:
        add(path, locale, raw ?? null)
    }
  }

  walk(entity.fields, doc, '', null, false)
  return leaves
}

export function leafDigest(leaf: Leaf | undefined): string {
  return leaf ? leaf.digest.join('\u0001') : ''
}
