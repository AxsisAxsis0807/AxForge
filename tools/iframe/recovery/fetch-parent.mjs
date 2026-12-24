import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const origin = new URL('https://axsisaxsis0807.github.io/AxForge/')
const expected = JSON.parse(await readFile(new URL('./parent-sha256.json', import.meta.url), 'utf8'))
for (const [path, sha] of Object.entries(expected)) {
  assert.match(path, /^(?:(?:index|iframe-stage)\.html|axforge-build\.json|assets\/[A-Za-z0-9_.-]+)$/)
  const response = await fetch(new URL(path, origin), { redirect: 'error', signal: AbortSignal.timeout(20_000) })
  assert.ok(response.ok, `${path} HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha, path)
  const target = join('recovery-output', path)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, bytes, { flag: 'wx' })
}
const identity = JSON.parse(await readFile('recovery-output/axforge-build.json', 'utf8'))
assert.equal(identity.build, '38869ca6d01bd7068466541b626e227ad037cf57')
assert.equal(identity.protocol, 3)
assert.equal(identity.revision, 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624')
console.log(`Verified ${Object.keys(expected).length} live files by SHA-256 for ${identity.build}`)
