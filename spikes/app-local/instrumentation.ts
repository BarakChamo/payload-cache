export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return
  const { revalidateTag } = await import('next/cache')
  const fire = (label: string) => {
    try { revalidateTag('n-inner', 'max'); console.log('[instr]', label, 'revalidateTag: no-throw') }
    catch (e: any) { console.log('[instr]', label, 'revalidateTag threw:', e?.name, JSON.stringify(e?.message)) }
  }
  fire('sync-in-register')
  setTimeout(() => fire('setTimeout-3s'), 3000)
}
