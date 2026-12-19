import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const parent = new URL('https://axsisaxsis0807.github.io/AxForge/')
const childrenOnly = process.argv.includes('--children')
const checkLive = childrenOnly || process.argv.includes('--live')
const stages = [process.env.VITE_IFRAME_STAGE_A_URL, process.env.VITE_IFRAME_STAGE_B_URL]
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
  assert.equal(new Set([parent.hostname, ...endpoints.map(url => url.hostname)]).size, 3,
    'Parent and stages require three separate GitHub Pages owners.')
  console.log('HTTPS Pages targets verified:', ...endpoints.map(url => url.href))
  if (checkLive) {
    const expected = JSON.parse(readFileSync(resolve(process.env.AXFORGE_PARENT_DIST ?? 'dist', 'axforge-build.json'), 'utf8'))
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
      const assets = [...(await page.text()).matchAll(/(?:src|href)="([^"]+\.js)"/g)]
      assert.ok(assets.length, endpoint.href)
      for (const [, path] of assets) {
        const url = new URL(path, endpoint)
        assert.equal(url.origin, endpoint.origin)
        const script = await fetchAsset(url, { method: 'HEAD' })
        assert.match(script.headers.get('content-type') ?? '', /javascript/)
      }
      const directory = endpoint === parent ? process.env.AXFORGE_PARENT_DIST ?? 'dist' : process.env.AXFORGE_STAGE_DIST ?? 'dist-stage'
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
