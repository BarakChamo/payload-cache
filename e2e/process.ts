/* Child processes for the e2e harness: synchronous commands and the `next start` server. */
import { spawn, execFileSync } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'

import { field, sleep } from './lib.ts'

const outputOf = (error: unknown, stream: 'stderr' | 'stdout') => {
	const out = field(error, stream)
	return typeof out === 'string' ? out : ''
}

export function run(
	cmd: string,
	args: string[],
	opts: { cwd: string; env?: Record<string, string>; logFile?: string; quiet?: boolean },
) {
	const started = Date.now()
	const logFile = opts.logFile ?? ''
	try {
		const out = execFileSync(cmd, args, {
			cwd: opts.cwd,
			encoding: 'utf8',
			env: { ...process.env, ...opts.env },
			maxBuffer: 256 * 1024 * 1024,
			stdio: ['ignore', 'pipe', 'pipe'],
		})
		if (logFile) {
			fs.appendFileSync(logFile, `$ ${cmd} ${args.join(' ')}\n${out}\n`)
		}
		return { ms: Date.now() - started, out }
	} catch (error) {
		const out = `${outputOf(error, 'stdout')}\n${outputOf(error, 'stderr')}`
		if (logFile) {
			fs.appendFileSync(logFile, `$ ${cmd} ${args.join(' ')}\n${out}\n`)
		}
		throw new Error(
			`${cmd} ${args.join(' ')} failed (exit ${String(field(error, 'status'))}):\n${out.slice(-4000)}`,
			{ cause: error },
		)
	}
}

async function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer()
		srv.unref()
		srv.on('error', reject)
		srv.listen(0, '127.0.0.1', () => {
			const address = srv.address()
			if (address === null || typeof address === 'string') {
				reject(new Error(`unexpected server address ${String(address)}`))
				return
			}
			srv.close(() => {
				resolve(address.port)
			})
		})
	})
}

export interface Server {
	base: string
	proc: ChildProcess
	logFile: string
	stop: () => Promise<void>
}

/** @description Signal the server's process group; it may already be gone. */
function killGroup(proc: ChildProcess, signal: NodeJS.Signals) {
	try {
		if (proc.pid !== undefined) {
			process.kill(-proc.pid, signal)
		}
	} catch {
		// Already gone
	}
}

export async function startServer(
	cwd: string,
	env: Record<string, string>,
	logFile: string,
): Promise<Server> {
	const port = await freePort()
	const out = fs.openSync(logFile, 'a')
	const proc = spawn('npx', ['next', 'start', '-p', String(port)], {
		cwd,
		detached: true,
		env: { ...process.env, ...env, PORT: String(port) },
		stdio: ['ignore', out, out],
	})
	// A function, so each call reads the exit code the process has now.
	const running = () => proc.exitCode === null
	const base = `http://localhost:${port}`
	const deadline = Date.now() + 60_000
	for (;;) {
		if (!running()) {
			throw new Error(`next start exited (${proc.exitCode}); see ${logFile}`)
		}
		try {
			const res = await fetch(`${base}/api/users/me`, { signal: AbortSignal.timeout(5000) })
			if (res.status < 500) {
				break
			}
		} catch {
			// Not up yet
		}
		if (Date.now() > deadline) {
			throw new Error(`next start did not become ready; see ${logFile}`)
		}
		await sleep(250)
	}
	return {
		base,
		logFile,
		proc,
		async stop() {
			if (!running()) {
				return
			}
			killGroup(proc, 'SIGTERM')
			for (let i = 0; i < 40 && running(); i += 1) {
				await sleep(100)
			}
			if (running()) {
				killGroup(proc, 'SIGKILL')
			}
		},
	}
}
