// Run against the production preview and the Vite development server.
const assert = require('node:assert/strict')
const { readdirSync } = require('node:fs')
const { resolve } = require('node:path')
const { chromium, webkit } = require('playwright')

const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const dev = process.env.CACHE_TEST_URL || 'http://127.0.0.1:5173/'
const assetDir = resolve(process.env.TEST_STAGE_DIST || resolve(__dirname, '../dist'), 'assets')
const entries = readdirSync(assetDir).filter(name => /^stage\.worker-.*\.js$/.test(name))
assert.equal(entries.length, 1)

async function checkProductionWorker(page) {
  const { identity, probes } = await page.evaluate(async entry => {
    const identity = await fetch('./axforge-build.json').then(response => response.json())
    const probes = []
    for (const backend of ['Asyncify', 'JSPI']) {
      const worker = new Worker(new URL('./assets/' + entry, location.href), { type: 'module' })
      let timeout
      try {
        const probe = await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error(backend + ' worker timed out')), 30_000)
          worker.onerror = event => reject(new Error(event.message))
          worker.onmessageerror = () => reject(new Error('Worker message could not be decoded'))
          const messages = []
          worker.onmessage = ({ data }) => {
            messages.push(data)
            if (messages.length === 1) {
              worker.postMessage({ id: 'first', job: { kind: 'runtime-probe', backend } })
              worker.postMessage({ id: 'duplicate', job: { kind: 'probe' } })
            }
            if ('result' in data || 'error' in data) {
              clearTimeout(timeout)
              timeout = setTimeout(() => resolve(messages), 300)
            }
          }
        })
        probes.push(probe)
      } finally {
        clearTimeout(timeout)
        worker.terminate()
      }
    }
    return { identity, probes }
  }, entries[0])

  for (const [index, backend] of ['Asyncify', 'JSPI'].entries()) {
    assert.deepEqual(probes[index], [
      { identity }, { id: 'first', result: { environment: { supported: true } } },
    ], backend + ' must send one identity and execute only the first request')
  }
  console.log('PASS: production worker sends one identity and executes one request in each runtime')
}

async function checkIdentityRejection(page) {
  await page.goto(dev + '@vite/client')
  const outcomes = await page.evaluate(async () => {
    const { workerRunner } = await import('/src/inference/threeStage/workerRunner.ts')
    const { buildIdentity } = await import('/src/inference/threeStage/buildIdentity.ts')
    const NativeWorker = window.Worker
    const outcomes = []
    for (const mismatch of [false, true]) {
      const hello = { identity: { ...buildIdentity, build: mismatch ? 'different-build' : buildIdentity.build } }
      const script = URL.createObjectURL(new Blob([`
        postMessage(${JSON.stringify(hello)})
        onmessage = () => postMessage(${JSON.stringify(hello)})
      `], { type: 'text/javascript' }))
      let dispatched = 0
      window.Worker = class extends NativeWorker {
        constructor(_url, options) { super(script, options) }
        postMessage(...args) { dispatched++; return super.postMessage(...args) }
      }
      try {
        await workerRunner(new AbortController().signal, () => {})({ kind: 'probe' }, [], 'test')
        outcomes.push({ dispatched })
      } catch (error) {
        outcomes.push({ dispatched, message: error.message })
      } finally {
        window.Worker = NativeWorker
        URL.revokeObjectURL(script)
      }
    }
    return outcomes
  })
  assert.equal(outcomes[0].dispatched, 1)
  assert.match(outcomes[0].message, /識別応答が重複/)
  assert.equal(outcomes[1].dispatched, 0)
  assert.match(outcomes[1].message, /識別情報が不一致/)
  console.log('PASS: runner rejects duplicate identity and refuses to dispatch on a build mismatch')
}

async function main() {
  const browser = process.env.TEST_BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'],
  })
  try {
    const page = await browser.newPage()
    await page.goto(base)
    await checkProductionWorker(page)
    await checkIdentityRejection(page)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
