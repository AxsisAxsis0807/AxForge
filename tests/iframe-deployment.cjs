const assert = require('node:assert/strict')
const fs = require('node:fs')
const { resolve } = require('node:path')
const { spawnSync } = require('node:child_process')

async function main() {
  const { stageHeaders } = await import('../tools/iframe/package-stage.mjs')
  const headers = stageHeaders('https://axsisaxsis0807.github.io, https://example.org')
  assert.match(headers['Content-Security-Policy'], /frame-ancestors https:\/\/axsisaxsis0807\.github\.io https:\/\/example\.org;/)
  for (const unsafe of ['', '*', 'https://example.org/', 'https://user@example.org', 'http://example.org', 'https://example.org\n*']) {
    assert.throws(() => stageHeaders(unsafe), /exact HTTPS origins/)
  }
  assert.match(headers['Content-Security-Policy'], /worker-src 'self'/)
  assert.match(headers['Content-Security-Policy'], /script-src 'self' 'wasm-unsafe-eval'/)
  const pages = childC => spawnSync(process.execPath, [resolve(__dirname, '../tools/iframe/pages-targets.mjs')], {
    encoding: 'utf8',
    env: { ...process.env, VITE_IFRAME_STAGE_A_URL: 'https://a.github.io/stage/iframe-stage.html',
      VITE_IFRAME_STAGE_B_URL: 'https://b.github.io/stage/iframe-stage.html', VITE_IFRAME_STAGE_C_URL: childC },
  })
  assert.equal(pages('').status, 0)
  assert.equal(pages('https://c.github.io/stage/iframe-stage.html').status, 0)
  assert.match(pages('https://b.github.io/other/iframe-stage.html').stderr, /separate GitHub Pages owners/)
  if (process.argv[2]) {
    const root = resolve(process.argv[2])
    assert.equal(fs.existsSync(resolve(root, 'index.html')), false)
    assert.ok(fs.existsSync(resolve(root, '.nojekyll')))
    const html = fs.readFileSync(resolve(root, 'iframe-stage.html'), 'utf8')
    const assets = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+)"/g)]
    assert.ok(assets.length)
    for (const [, path] of assets) assert.ok(fs.existsSync(resolve(root, path)), path)
    assert.ok(fs.readdirSync(resolve(root, 'assets')).some(name => name.endsWith('.wasm')))
  }
  console.log('PASS: stage host allowlist, CSP and relocatable stage assets')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
