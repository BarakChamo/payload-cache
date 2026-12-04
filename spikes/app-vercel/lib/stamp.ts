export const stamp = (label: string) => ({ label, at: Date.now(), nonce: Math.random().toString(36).slice(2, 10) })
