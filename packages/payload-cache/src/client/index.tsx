'use client'

import { formatAdminURL } from 'payload/shared'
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null

const isStringList = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === 'string')

/** @description Checks the response of the plugin's status endpoint. */
function isStatus(value: unknown): value is Status {
	return (
		isRecord(value) &&
		isStringList(value.collections) &&
		isStringList(value.globals) &&
		(value.namespace === null || typeof value.namespace === 'string') &&
		typeof value.prefix === 'string' &&
		typeof value.transport === 'string'
	)
}

/**
 * @description URL of one of the plugin's endpoints, with the Next.js `basePath` (`NEXT_BASE_PATH`)
 * in front of the API route. Exported for tests.
 */
export function endpointURL(
	apiRoute: string,
	path: '/payload-cache/purge' | '/payload-cache/status',
) {
	return formatAdminURL({ apiRoute, path })
}

async function loadStatus(apiRoute: string): Promise<null | Status> {
	const res = await fetch(endpointURL(apiRoute, '/payload-cache/status'), {
		credentials: 'include',
	})
	if (res.status === 403) {
		return null
	}
	if (!res.ok) {
		throw new Error(`status ${res.status}`)
	}
	const json: unknown = await res.json()
	if (!isStatus(json)) {
		throw new Error('unexpected status response')
	}
	return json
}

type PurgeOutcome = { error: string; ok: false } | { ok: true; tags: number }

/** @description Calls the plugin's purge endpoint; never throws. */
async function requestPurge(
	apiRoute: string,
	body: Record<string, unknown>,
): Promise<PurgeOutcome> {
	try {
		const res = await fetch(endpointURL(apiRoute, '/payload-cache/purge'), {
			body: JSON.stringify(body),
			credentials: 'include',
			headers: { 'content-type': 'application/json' },
			method: 'POST',
		})
		const json: unknown = await res.json()
		const record = isRecord(json) ? json : {}
		if (!res.ok) {
			const reason: unknown = record.error ?? `status ${res.status}`
			throw new Error(String(reason))
		}
		if (!Array.isArray(record.tags)) {
			throw new TypeError('unexpected purge response')
		}
		return { ok: true, tags: record.tags.length }
	} catch (error) {
		return { error: String(error), ok: false }
	}
}

/**
 * @description Dashboard panel added by the payload-cache plugin: purge everything, a collection, a
 * global or one document. Registered automatically as `beforeDashboard`; disable with `admin.panel:
 * false`.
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
		loadStatus(apiRoute)
			.then((loaded) => {
				setStatus(loaded)
			})
			.catch((error_: unknown) => {
				setError(String(error_))
			})
	}, [apiRoute])

	const purge = useCallback(
		async (body: Record<string, unknown>, label: string) => {
			setBusy(true)
			setMessage(null)
			setError(null)
			const outcome = await requestPurge(apiRoute, { ...body, hard })
			if (outcome.ok) {
				setMessage(
					`Purged ${label} (${outcome.tags} tag${outcome.tags === 1 ? '' : 's'}${hard ? ', immediate' : ''}).`,
				)
			} else {
				setError(outcome.error)
			}
			setBusy(false)
		},
		[apiRoute, hard],
	)

	if (status === null) {
		return null
	}

	const [kind = '', slug = ''] = target.split(':')
	const purgeTarget = () => {
		if (kind === 'global') {
			void purge({ global: slug }, `global ${slug}`)
			return
		}
		void purge(
			{ collection: slug, id: docId || undefined },
			docId ? `${slug} ${docId}` : `collection ${slug}`,
		)
	}

	return (
		<section aria-label="Cache" style={box}>
			<h4 style={{ margin: '0 0 8px' }}>Cache</h4>
			<p style={{ margin: '0 0 12px', opacity: 0.7 }}>
				Content updates are invalidated automatically. Use these controls only if something looks
				stale.
			</p>
			<div style={row}>
				<button
					disabled={busy}
					onClick={() => {
						void purge({ all: true }, 'everything')
					}}
					style={btn}
					type="button"
				>
					Purge everything
				</button>
				<select
					aria-label="Collection or global"
					onChange={(e) => {
						setTarget(e.target.value)
					}}
					style={select}
					value={target}
				>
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
						onChange={(e) => {
							setDocId(e.target.value)
						}}
						placeholder="Document ID (optional)"
						style={select}
						value={docId}
					/>
				)}
				<button disabled={busy || kind === ''} onClick={purgeTarget} style={btn} type="button">
					Purge
				</button>
				<label style={{ ...row, gap: 4 }}>
					<input
						checked={hard}
						onChange={(e) => {
							setHard(e.target.checked)
						}}
						type="checkbox"
					/>{' '}
					Expire immediately
				</label>
			</div>
			{(message ?? '') !== '' && <p style={{ margin: '12px 0 0' }}>{message}</p>}
			{(error ?? '') !== '' && (
				<p style={{ color: 'var(--theme-error-500, #c00)', margin: '12px 0 0' }}>{error}</p>
			)}
			<p style={{ fontSize: 12, margin: '12px 0 0', opacity: 0.6 }}>
				Transport: {status.transport} · Tag prefix: {status.prefix}
				{(status.namespace ?? '') === '' ? '' : `:${status.namespace}`}
			</p>
		</section>
	)
}
