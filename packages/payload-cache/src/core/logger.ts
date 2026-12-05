import type { Logger } from './types.js'

/* eslint-disable @typescript-eslint/no-explicit-any */

const PREFIX = '[payload-cache]'

/**
 * @description Wrap Payload's pino logger (or console) with a fixed prefix and an optional debug
 * gate.
 */
export function createLogger(base: any, debug: boolean): Logger {
	const target = base ?? console
	const call = (
		level: 'debug' | 'error' | 'info' | 'warn',
		msg: string,
		extra?: Record<string, unknown>,
	) => {
		const fn = target[level] ?? target.log ?? console.log
		try {
			if (extra && target !== console) {
				fn.call(target, { ...extra, msg: `${PREFIX} ${msg}` })
			} else if (extra) {
				fn.call(target, `${PREFIX} ${msg}`, extra)
			} else {
				fn.call(target, `${PREFIX} ${msg}`)
			}
		} catch {
			console.log(`${PREFIX} ${msg}`, extra ?? '')
		}
	}
	return {
		debug: (msg, extra) => {
			// Debug output goes through `info` so it shows without changing Payload's log level.
			if (debug) {
				call('info', msg, extra)
			}
		},
		error: (msg, extra) => {
			call('error', msg, extra)
		},
		info: (msg, extra) => {
			call('info', msg, extra)
		},
		warn: (msg, extra) => {
			call('warn', msg, extra)
		},
	}
}

const warned = new Set<string>()
/** @description Log a warning once per process. */
export function warnOnce(log: Logger, key: string, msg: string): void {
	if (warned.has(key)) {
		return
	}
	warned.add(key)
	log.warn(msg)
}

/** @description Log an informational message once per process. */
export function infoOnce(log: Logger, key: string, msg: string): void {
	if (warned.has(key)) {
		return
	}
	warned.add(key)
	log.info(msg)
}
