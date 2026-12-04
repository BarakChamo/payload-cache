const g = globalThis as any
g.__errlog ??= []
export const errlog: any[] = g.__errlog
