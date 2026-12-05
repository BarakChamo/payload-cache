import { prop } from './guards.js'
import type { Logger } from './types.js'

const PREFIX = '[payload-cache]'

type Level = 'debug' | 'error' | 'info' | 'warn'

/** @description A property of the logger, which may be any value (or no object at all). */
function lookup(target: unknown, key: string): unknown {
	if ((typeof target === 'object' && target !== null) || typeof target === 'function') {
		return prop(target, key)
	}
	return undefined
}

function fallback(msg: string, extra?: Record<string, unknown>): void {
	console.log(`${PREFIX} ${msg}`, extra ?? '')
}

/**
 * @description Wrap Payload's pino logger (or console) with a fixed prefix and an optional debug
 * gate.
 */
export function createLogger(base: unknown, debug: boolean): Logger {
	const target = base ?? console
	const call = (level: Level, msg: string, extra?: Record<string, unknown>) => {
		const fn = lookup(target, level) ?? lookup(target, 'log') ?? console.log
		// Calling a non-function throws, which the catch below turned into the console fallback.
		if (typeof fn !== 'function') {
			fallback(msg, extra)
			return
		}
		try {
			if (extra !== undefined && target !== console) {
				Reflect.apply(fn, target, [{ ...extra, msg: `${PREFIX} ${msg}` }])
			} else if (extra === undefined) {
				Reflect.apply(fn, target, [`${PREFIX} ${msg}`])
			} else {
				Reflect.apply(fn, target, [`${PREFIX} ${msg}`, extra])
			}
		} catch {
			fallback(msg, extra)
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
