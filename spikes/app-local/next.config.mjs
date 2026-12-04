const mode = process.env.Q1_MODE || 'plain'
/** @type {import('next').NextConfig} */
const config = {
  cacheComponents: true,
  ...(mode === 'transpile' ? { transpilePackages: ['pkg-use-cache', 'pkg-tagger'] } : {}),
  ...(mode === 'external' ? { serverExternalPackages: ['pkg-use-cache', 'pkg-tagger'] } : {}),
  ...(mode === 'external-tagger' ? { serverExternalPackages: ['pkg-tagger'] } : {}),
  ...(mode === 'external-usecache' ? { serverExternalPackages: ['pkg-use-cache'] } : {}),
}
console.log('[next.config] Q1_MODE=' + mode)
export default config
