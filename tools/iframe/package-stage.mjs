import { readFileSync, writeFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export function stageHeaders(origins) {
  const list = origins.split(',').map(value => value.trim())
  if (!list.length || list.some(value => {
    try {
      const url = new URL(value)
      return url.protocol !== 'https:' || url.origin !== value || url.username || url.password
    } catch { return true }
  })) throw new Error('VITE_IFRAME_PARENT_ORIGINS must contain exact HTTPS origins.')
  const ancestors = [...new Set(list)].join(' ')
  return {
    'Content-Security-Policy': `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'self'; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'none'`,
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.argv[2] ?? 'dist-stage')
  const headers = stageHeaders(process.env.VITE_IFRAME_PARENT_ORIGINS ?? '')
  const html = readFileSync(resolve(directory, 'iframe-stage.html'), 'utf8')
  if (!html.includes('./assets/') || /(?:src|href)="\/[^"]*assets\//.test(html)) throw new Error('Build with --base=./ first.')
  // Remove the app landing page from the stage distribution.
  rmSync(resolve(directory, 'index.html'), { force: true })
  writeFileSync(resolve(directory, '_headers'), '/*\n' + Object.entries(headers).map(([key, value]) => `  ${key}: ${value}\n`).join(''))
  writeFileSync(resolve(directory, '.nojekyll'), '')
}
