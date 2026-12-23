import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const parent = new URL('https://axsisaxsis0807.github.io/AxForge/')
const childrenOnly = process.argv.includes('--children')
const checkLive = childrenOnly || process.argv.includes('--live')
const parentDist = process.env.AXFORGE_PARENT_DIST ?? 'dist'
const stageDist = process.env.AXFORGE_STAGE_DIST ?? 'dist-stage'
const manifest = resolve(parentDist, 'axforge-pages-targets.json')
const [a, b, c] = [process.env.VITE_IFRAME_STAGE_A_URL, process.env.VITE_IFRAME_STAGE_B_URL, process.env.VITE_IFRAME_STAGE_C_URL]
const stages = c ? [a, b, c] : [a, b]
if (!stages.some(Boolean)) {
  if (checkLive) throw Error('Specify both stage Pages URLs.')
  console.log('Artifact build without predefined stage URLs.')
} else {
  const endpoints = stages.map(value => {
    const url = new URL(value ?? '')
    assert.match(url.hostname, /^[a-z0-9-]+\.github\.io$/)
    assert.equal(url.protocol, 'https:')
    assert.ok(!url.port && !url.username && !url.password && !url.search && !url.hash)
    assert.ok(url.pathname.endsWith('/iframe-stage.html'))
    return url
  })
  assert.equal(new Set([parent.hostname, ...endpoints.map(url => url.hostname)]).size, endpoints.length + 1,
    'Parent and each configured child require separate GitHub Pages owners.')
  const urls = endpoints.map(url => url.href)
  if (process.argv.includes('--record')) writeFileSync(manifest, JSON.stringify(urls) + '\n')
  console.log('HTTPS Pages targets verified:', ...endpoints.map(url => url.href))
  if (checkLive) {
    assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), urls, 'Published targets must match the candidate build configuration.')
    const expected = JSON.parse(readFileSync(resolve(parentDist, 'axforge-build.json'), 'utf8'))
    async function fetchAsset(url, options = {}) {
      const response = await fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(20000) })
      assert.ok(response.ok, `${url}: HTTP ${response.status}`)
      return response
    }
    for (const endpoint of childrenOnly ? endpoints : [parent, ...endpoints]) {
      const identity = await fetchAsset(new URL('axforge-build.json', endpoint))
      assert.deepEqual(await identity.json(), expected, endpoint.href)
      const page = await fetchAsset(endpoint)
      assert.match(page.headers.get('content-type') ?? '', /^text\/html/)
      console.log(endpoint.href, 'CSP:', page.headers.get('content-security-policy') ?? 'unset',
        'Permissions-Policy:', page.headers.get('permissions-policy') ?? 'unset')
      const scripts = html => [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map(([, path]) => path).sort()
      const directory = endpoint === parent ? parentDist : stageDist
      const assets = scripts(await page.text())
      assert.ok(assets.length, endpoint.href)
      assert.deepEqual(assets, scripts(readFileSync(resolve(directory, endpoint === parent ? 'index.html' : 'iframe-stage.html'), 'utf8')), endpoint.href)
      for (const path of assets) {
        const url = new URL(path, endpoint)
        assert.equal(url.origin, endpoint.origin)
        const script = await fetchAsset(url, { method: 'HEAD' })
        assert.match(script.headers.get('content-type') ?? '', /javascript/)
      }
      const wasm = readdirSync(resolve(directory, 'assets')).filter(name => /\.(wasm)$/.test(name))
      assert.ok(wasm.some(name => name.includes('jspi')) && wasm.some(name => name.includes('asyncify')))
      for (const name of wasm) {
        const response = await fetchAsset(new URL('assets/' + name, endpoint), { method: 'HEAD' })
        assert.match(response.headers.get('content-type') ?? '', /^application\/wasm/)
      }
    }
    console.log('Live Pages HTML, JS, WASM and artifact identities verified.')
  }
}
