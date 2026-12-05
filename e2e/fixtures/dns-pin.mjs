// Preload: pin PIN_HOST to PIN_IP for this process (the local network's DNS for vercel.app is wrong).
import dns from 'node:dns'

const host = process.env.PIN_HOST,
	ip = process.env.PIN_IP
const original = dns.lookup
dns.lookup = (h, o, cb) => {
	if (typeof o === 'function') {
		;[cb, o] = [o, {}]
	}
	if (h !== host) {
		original(h, o, cb)
		return
	}
	o?.all ? cb(null, [{ address: ip, family: 4 }]) : cb(null, ip, 4)
}
