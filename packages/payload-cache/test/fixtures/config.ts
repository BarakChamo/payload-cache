import type { Block, CollectionConfig, Config, GlobalConfig } from 'payload'

import { BlocksFeature, lexicalEditor, LinkFeature, RelationshipFeature, UploadFeature } from '@payloadcms/richtext-lexical'
import os from 'node:os'
import path from 'node:path'
import { buildConfig } from 'payload'

import type { PayloadCacheOptions } from '../../src/core/options.js'

import { payloadCache } from '../../src/plugin/index.js'

/**
 * One schema that exercises every shape the tag computation must handle:
 * drafts, per-locale fallbacks (de -> fr -> en), relationships (mono, poly, hasMany),
 * uploads, joins, blocks, Lexical relationship/upload/link nodes and Lexical blocks,
 * arrays, named groups and tabs, trash, globals with and without drafts.
 */

export const CalloutBlock: Block = {
  fields: [
    { name: 'text', type: 'text' },
    { name: 'relatedPost', relationTo: 'posts', type: 'relationship' },
  ],
  slug: 'callout',
}

const HeroBlock: Block = {
  fields: [
    { name: 'heading', type: 'text' },
    { name: 'image', relationTo: 'media', type: 'upload' },
  ],
  slug: 'hero',
}

const RelatedBlock: Block = {
  fields: [{ hasMany: true, name: 'posts', relationTo: 'posts', type: 'relationship' }],
  slug: 'related',
}

const editor = lexicalEditor({
  features: ({ defaultFeatures }) => [
    ...defaultFeatures.filter((f) => !['link', 'relationship', 'upload'].includes(f.key)),
    LinkFeature({ enabledCollections: ['posts', 'pages'] }),
    RelationshipFeature(),
    UploadFeature(),
    BlocksFeature({ blocks: [CalloutBlock] }),
  ],
})

const Users: CollectionConfig = {
  auth: true,
  fields: [{ name: 'name', type: 'text' }],
  slug: 'users',
}

const Media: CollectionConfig = {
  access: { read: () => true },
  fields: [{ name: 'alt', type: 'text' }],
  slug: 'media',
  upload: { staticDir: path.join(os.tmpdir(), 'payload-cache-test-media') },
}

const Authors: CollectionConfig = {
  access: { read: () => true },
  fields: [
    { name: 'name', type: 'text' },
    { index: true, name: 'slug', type: 'text', unique: true },
    { name: 'bio', type: 'textarea' },
    { name: 'avatar', relationTo: 'media', type: 'upload' },
    { collection: 'posts', name: 'posts', on: 'author', type: 'join' },
  ],
  slug: 'authors',
}

const Categories: CollectionConfig = {
  access: { read: () => true },
  fields: [
    { localized: true, name: 'title', type: 'text' },
    { index: true, name: 'slug', type: 'text' },
  ],
  slug: 'categories',
}

const Posts: CollectionConfig = {
  access: { read: ({ req }) => (req.user ? true : { _status: { equals: 'published' } }) },
  defaultSort: '-publishedAt',
  fields: [
    { localized: true, name: 'title', type: 'text' },
    { index: true, name: 'slug', type: 'text', unique: true },
    { name: 'author', relationTo: 'authors', type: 'relationship' },
    { hasMany: true, name: 'categories', relationTo: 'categories', type: 'relationship' },
    { name: 'publishedAt', type: 'date' },
    { name: 'featured', type: 'checkbox' },
    { name: 'views', type: 'number' },
    { editor, localized: true, name: 'content', type: 'richText' },
    { blocks: [HeroBlock, RelatedBlock], name: 'layout', type: 'blocks' },
    {
      fields: [
        { localized: true, name: 'title', type: 'text' },
        { name: 'image', relationTo: 'media', type: 'upload' },
      ],
      name: 'meta',
      type: 'group',
    },
    { fields: [{ name: 'tag', type: 'text' }], name: 'tags', type: 'array' },
    {
      tabs: [
        { fields: [{ name: 'summary', type: 'textarea' }], label: 'Summary' },
        { fields: [{ name: 'canonical', type: 'text' }], name: 'seo' },
      ],
      type: 'tabs',
    },
  ],
  slug: 'posts',
  trash: true,
  versions: { drafts: true },
}

const Pages: CollectionConfig = {
  access: { read: () => true },
  fields: [
    { name: 'title', type: 'text' },
    { index: true, name: 'slug', type: 'text' },
    { name: 'parent', relationTo: 'pages', type: 'relationship' },
    { name: 'linked', relationTo: ['posts', 'categories'], type: 'relationship' },
    { hasMany: true, name: 'highlights', relationTo: ['posts', 'authors'], type: 'relationship' },
  ],
  slug: 'pages',
}

const Header: GlobalConfig = {
  access: { read: () => true },
  fields: [
    {
      fields: [
        { localized: true, name: 'label', type: 'text' },
        { name: 'page', relationTo: 'pages', type: 'relationship' },
      ],
      name: 'nav',
      type: 'array',
    },
  ],
  slug: 'header',
}

const Settings: GlobalConfig = {
  access: { read: () => true },
  fields: [
    { name: 'siteName', type: 'text' },
    { name: 'featuredPost', relationTo: 'posts', type: 'relationship' },
  ],
  slug: 'settings',
  versions: { drafts: true },
}

export type DbKind = 'mongo' | 'postgres' | 'sqlite'

export const dbKind = (process.env.PC_DB ?? 'sqlite') as DbKind

export async function dbAdapter(kind: DbKind, name: string): Promise<Config['db']> {
  switch (kind) {
    case 'postgres': {
      const { postgresAdapter } = await import('@payloadcms/db-postgres')
      return postgresAdapter({
        // Small pools: many Payload instances share one server (max_connections 100 by default).
        pool: {
          connectionString: process.env.PC_POSTGRES_URL ?? 'postgres://postgres:postgres@localhost:54329/payload_cache',
          idleTimeoutMillis: 1000,
          max: 4,
        },
        push: true,
        schemaName: name.replace(/[^a-z0-9_]/gi, '_').toLowerCase(),
      })
    }
    case 'mongo': {
      const { mongooseAdapter } = await import('@payloadcms/db-mongodb')
      return mongooseAdapter({
        url:
          process.env.PC_MONGO_URL ??
          `mongodb://localhost:27029/${name.replace(/[^a-z0-9_]/gi, '_')}?replicaSet=rs0&directConnection=true`,
      })
    }
    default: {
      const { sqliteAdapter } = await import('@payloadcms/db-sqlite')
      const file = path.join(os.tmpdir(), `payload-cache-${name}-${process.pid}.db`)
      return sqliteAdapter({ client: { url: `file:${file}` }, push: true })
    }
  }
}

export async function makeConfig(
  options: PayloadCacheOptions & {
    name: string
    localized?: boolean
    extra?: Partial<Config>
    /** Collections appended to the standard schema (scenario tests). */
    extraCollections?: CollectionConfig[]
  },
) {
  const { extra, extraCollections = [], localized = true, name, ...pluginOptions } = options
  return buildConfig({
    admin: { user: 'users' },
    collections: [Users, Media, Authors, Categories, Posts, Pages, ...extraCollections],
    db: await dbAdapter(dbKind, name),
    editor,
    globals: [Header, Settings],
    localization: localized
      ? {
          defaultLocale: 'en',
          fallback: true,
          locales: [{ code: 'en', label: 'English' }, { code: 'fr', label: 'French' }, { code: 'de', fallbackLocale: 'fr', label: 'German' }],
        }
      : undefined,
    plugins: [payloadCache({ admin: { panel: false }, ...pluginOptions })],
    secret: 'payload-cache-test-secret-0123456789abcdef',
    telemetry: false,
    typescript: { autoGenerate: false },
    ...extra,
  })
}
