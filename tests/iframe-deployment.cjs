const assert = require('node:assert/strict')
const fs = require('node:fs')
const { resolve } = require('node:path')

async function main() {
  const { stageHeaders } = await import('../tools/iframe/package-stage.mjs')
  const headers = stageHeaders('https://axsisaxsis0807.github.io, https://example.org')
  assert.match(headers['Content-Security-Policy'], /frame-ancestors https:\/\/axsisaxsis0807\.github\.io https:\/\/example\.org;/)
  for (const unsafe of ['', '*', 'https://example.org/', 'https://user@example.org', 'http://example.org', 'https://example.org\n*']) {
    assert.throws(() => stageHeaders(unsafe), /exact HTTPS origins/)
  }
  assert.match(headers['Content-Security-Policy'], /worker-src 'self'/)
  assert.match(headers['Content-Security-Policy'], /script-src 'self' 'wasm-unsafe-eval'/)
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
