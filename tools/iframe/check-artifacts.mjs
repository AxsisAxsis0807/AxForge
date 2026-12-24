import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const parent = resolve(process.argv[2] ?? 'dist')
const stages = (process.argv.length > 3 ? process.argv.slice(3) : ['dist-stage']).map(path => resolve(path))
const read = (directory, file) => readFileSync(resolve(directory, file), 'utf8')
const identity = JSON.parse(read(parent, 'axforge-build.json'))
assert.equal(identity.protocol, 3)
assert.match(identity.revision, /^[a-f0-9]{40}$/)
assert.ok(identity.graphs.split('/').length === 5 && identity.graphs.split('/').every(graph => /^[a-f0-9]{64}$/.test(graph)))
assert.equal(identity.routes, 'A/B/C')
assert.ok(typeof identity.build === 'string' && identity.build.length > 0)
const expectedBuild = process.env.GITHUB_SHA || process.env.VITE_BUILD_ID
if (expectedBuild) assert.equal(identity.build, expectedBuild)
for (const stage of stages) {
  assert.deepEqual(JSON.parse(read(stage, 'axforge-build.json')), identity, stage)
  const html = read(stage, 'iframe-stage.html')
  assert.ok(html.includes('./assets/'), stage)
  assert.ok(!/(?:src|href)="\/[^"]*assets\//.test(html), stage)
}
console.log('Parent and stage artifact identity verified:', identity.build)
