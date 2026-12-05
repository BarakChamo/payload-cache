// Preload: pin PIN_HOST to PIN_IP for this process (the local network's DNS for vercel.app is wrong).
import dns from 'node:dns'

const host = process.env.PIN_HOST,
	ip = process.env.PIN_IP
const original = dns.lookup
/**
 * @param { string } hostname The host to look up.
 * @param { import('node:dns').LookupOptions | number | Function } optionsOrCallback Lookup options
 *   (or the address family), or the callback when no options are passed.
 * @param { Function } [maybeCallback] The callback, when options are passed.
 */
dns.lookup = (hostname, optionsOrCallback, maybeCallback) => {
	const callback = typeof optionsOrCallback === 'function' ? optionsOrCallback : maybeCallback
	const options = typeof optionsOrCallback === 'function' ? {} : optionsOrCallback
	if (hostname !== host) {
		original(hostname, options, callback)
		return
	}
	if (typeof options === 'object' && options.all === true) {
		callback(null, [{ address: ip, family: 4 }])
		return
	}
	callback(null, ip, 4)
}
