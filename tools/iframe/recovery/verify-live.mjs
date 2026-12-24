import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
const data = async name => JSON.parse(await readFile(new URL(name, import.meta.url), 'utf8'))
const candidate = await data('candidate-sha256.json')
const old = await data('parent-sha256.json')
const targets = ['axforge-prep', 'axforge-runtime', 'axforge-output'].map(owner =>
  new URL(`https://${owner}.github.io/axforge-stage/`))
const check = async (base, files) => {
  const entries = Object.entries(files).filter(([name]) => !['.nojekyll', '_headers'].includes(name))
  for (let offset = 0; offset < entries.length; offset += 8) {
    await Promise.all(entries.slice(offset, offset + 8).map(async ([name, expected]) => {
      const url = new URL(name, base)
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
      assert.ok(response.ok, `${url} HTTP ${response.status}`)
      const content = response.headers.get('content-type') ?? ''
      if (name.endsWith('.wasm')) assert.match(content, /^application\/wasm/, url.href)
      if (name.endsWith('.js')) assert.match(content, /javascript/, url.href)
      const actual = createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')
      assert.equal(actual, expected, url.href)
    }))
  }
  console.log(`Verified ${entries.length} public file hashes at ${base}`)
}
if (process.env.ROLLOUT_MODE === 'child-c') await check(targets[2], candidate.child)
else {
  const retained = Object.fromEntries(Object.entries(old).filter(([name]) => name.startsWith('assets/')))
  await check(new URL('https://axsisaxsis0807.github.io/AxForge/'), { ...candidate.parent, ...retained })
  assert.equal(Object.keys(retained).length, 49)
  console.log('Verified all 49 retained parent asset hashes')
  await Promise.all(targets.map(target => check(target, candidate.child)))
}
