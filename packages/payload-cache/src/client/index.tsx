'use client'

import type { CSSProperties } from 'react'

import { useCallback, useEffect, useState } from 'react'

interface Status {
  collections: string[]
  globals: string[]
  namespace: null | string
  prefix: string
  transport: string
}

const box: CSSProperties = {
  border: '1px solid var(--theme-elevation-150, #ddd)',
  borderRadius: 'var(--style-radius-m, 4px)',
  marginBottom: 'calc(var(--base, 20px) * 1.5)',
  padding: 'var(--base, 20px)',
}
const row: CSSProperties = { alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: 8 }
const btn: CSSProperties = {
  background: 'var(--theme-elevation-800, #222)',
  border: 0,
  borderRadius: 'var(--style-radius-s, 3px)',
  color: 'var(--theme-elevation-0, #fff)',
  cursor: 'pointer',
  font: 'inherit',
  padding: '6px 12px',
}
const select: CSSProperties = { font: 'inherit', padding: '5px 8px' }

/**
 * Dashboard panel added by the payload-cache plugin: purge everything, a collection, a global
 * or one document. Registered automatically as `beforeDashboard`; disable with `admin.panel: false`.
 */
export function CachePanel({ apiRoute = '/api' }: { apiRoute?: string }) {
  const [status, setStatus] = useState<null | Status>(null)
  const [error, setError] = useState<null | string>(null)
  const [message, setMessage] = useState<null | string>(null)
  const [target, setTarget] = useState('')
  const [docId, setDocId] = useState('')
  const [hard, setHard] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    fetch(`${apiRoute}/payload-cache/status`, { credentials: 'include' })
      .then(async (res) => {
        if (res.status === 403) return null
        if (!res.ok) throw new Error(`status ${res.status}`)
        return (await res.json()) as Status
      })
      .then(setStatus)
      .catch((e) => setError(String(e)))
  }, [apiRoute])

  const purge = useCallback(
    async (body: Record<string, unknown>, label: string) => {
      setBusy(true)
      setMessage(null)
      setError(null)
      try {
        const res = await fetch(`${apiRoute}/payload-cache/purge`, {
          body: JSON.stringify({ ...body, hard }),
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          method: 'POST',
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error ?? `status ${res.status}`)
        setMessage(`Purged ${label} (${json.tags.length} tag${json.tags.length === 1 ? '' : 's'}${hard ? ', immediate' : ''}).`)
      } catch (e) {
        setError(String(e))
      } finally {
        setBusy(false)
      }
    },
    [apiRoute, hard],
  )

  if (!status && !error) return null
  if (!status) return null

  const [kind, slug] = target.split(':') as ['collection' | 'global' | '', string]

  return (
    <section aria-label="Cache" style={box}>
      <h4 style={{ margin: '0 0 8px' }}>Cache</h4>
      <p style={{ margin: '0 0 12px', opacity: 0.7 }}>
        Content updates are invalidated automatically. Use these controls only if something looks stale.
      </p>
      <div style={row}>
        <button disabled={busy} onClick={() => purge({ all: true }, 'everything')} style={btn} type="button">
          Purge everything
        </button>
        <select aria-label="Collection or global" onChange={(e) => setTarget(e.target.value)} style={select} value={target}>
          <option value="">Choose a collection or global…</option>
          <optgroup label="Collections">
            {status.collections.map((c) => (
              <option key={c} value={`collection:${c}`}>
                {c}
              </option>
            ))}
          </optgroup>
          <optgroup label="Globals">
            {status.globals.map((g) => (
              <option key={g} value={`global:${g}`}>
                {g}
              </option>
            ))}
          </optgroup>
        </select>
        {kind === 'collection' && (
          <input
            aria-label="Document ID (optional)"
            onChange={(e) => setDocId(e.target.value)}
            placeholder="Document ID (optional)"
            style={select}
            value={docId}
          />
        )}
        <button
          disabled={busy || !kind}
          onClick={() =>
            kind === 'global'
              ? purge({ global: slug }, `global ${slug}`)
              : purge({ collection: slug, id: docId || undefined }, docId ? `${slug} ${docId}` : `collection ${slug}`)
          }
          style={btn}
          type="button"
        >
          Purge
        </button>
        <label style={{ ...row, gap: 4 }}>
          <input checked={hard} onChange={(e) => setHard(e.target.checked)} type="checkbox" /> Expire immediately
        </label>
      </div>
      {message && <p style={{ margin: '12px 0 0' }}>{message}</p>}
      {error && <p style={{ color: 'var(--theme-error-500, #c00)', margin: '12px 0 0' }}>{error}</p>}
      <p style={{ fontSize: 12, margin: '12px 0 0', opacity: 0.6 }}>
        Transport: {status.transport} · Tag prefix: {status.prefix}
        {status.namespace ? `:${status.namespace}` : ''}
      </p>
    </section>
  )
}
