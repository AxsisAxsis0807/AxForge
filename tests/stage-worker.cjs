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
    const [hello, ...messages] = probes[index]
    assert.deepEqual(hello, { identity })
    assert(messages.every(message => message.id === 'first'), backend + ' must execute only the first request')
    const result = messages.at(-1).result
    assert.equal(result.environment.supported, true)
    assert.deepEqual(result.runtimeDiagnostic, {
      identity, backend, origin: new URL(base).origin, ortVersion: '1.31.0-dev.20260914-8d85527a0',
    })
    const trace = messages.filter(message => message.event?.phase === '詳細計測').at(-1).event.values.trace
    assert.equal(trace.ort.moduleLoads, 1)
    assert.equal(trace.ort.smallProbeSessionCreates, 1)
    assert.equal(trace.ort.modelSessionCreates, 0)
    assert(trace.ort.wasmInstancesObserved >= 1)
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

async function checkRuntimeLifecycle(page) {
  await page.goto(dev + '@vite/client')
  const workerRoute = '**/runtime-lifecycle-test.worker.js?*'
  await page.route(workerRoute, route => route.fulfill({
    contentType: 'text/javascript',
    body: `(${async () => {
      const ort = await import('/src/inference/ortRuntime.ts')
      const { createInitializationTrace } = await import('/src/inference/initializationTrace.ts')
      const { searchParams } = new URL(location.href)
      const backend = searchParams.get('backend')
      const fail = searchParams.get('fail') === 'true'
      if (fail) {
        const rejectAllocation = async () => { throw new RangeError('test WASM allocation failure') }
        WebAssembly.instantiate = rejectAllocation
        WebAssembly.instantiateStreaming = rejectAllocation
      }
      let snapshot
      const trace = createInitializationTrace(value => { snapshot = value; })
      ort.setOrtTrace(trace)
      const first = ort.configureStageOrt(backend)
      const shared = first === ort.configureStageOrt(backend)
      const mismatch = await ort.configureStageOrt(backend === 'JSPI' ? 'Asyncify' : 'JSPI')
        .then(() => '', error => error.message)
      await first
      const attemptedBeforeCreate = snapshot.ort.wasmInstantiationAttemptsObserved
      const { graph, bytes } = ort.smallOnnxFixture()
      const adapter = await navigator.gpu.requestAdapter()
      const device = await adapter.requestDevice()
      ort.env.webgpu.device = device
      let failure, retryError, output
      try {
        const session = await ort.createStageSession(graph,
          { executionProviders: ['webgpu'], externalData: [{ path: 'weights.bin',
            data: backend === 'JSPI' ? new Blob([bytes]) : new Uint8Array(bytes) }] },
          'model-session-create', trace)
        const input = new ort.Tensor('float32', [3], [1])
        const { y } = await session.run({ x: input })
        output = (await y.getData())[0]
        y.dispose()
        input.dispose()
        await session.release()
      } catch (error) {
        failure = String(error)
        retryError = await ort.configureStageOrt(backend).then(() => '', error => error.message)
      } finally {
        device.destroy()
      }
      const state = ort.finishStageOrt()
      trace.close()
      postMessage({ backend, shared, mismatch, output, failure, retryError, state, attemptedBeforeCreate, ort: snapshot.ort })
    }})()`,
  }))
  const results = await page.evaluate(async () => {
    const { workerRunner } = await import('/src/inference/threeStage/workerRunner.ts')
    const { generateDiagnostic } = await import('/src/inference/threeStage/controller.ts')
    const events = []
    const report = (phase, values) => events.push({ phase, values })
    const signal = new AbortController().signal
    const run = workerRunner(signal, report)
    const { runtimeDiagnostic } = await run({ kind: 'runtime-probe', backend: 'JSPI' }, [], 'probe')
    const errors = []
    for (const diagnostic of [
      undefined,
      { ...runtimeDiagnostic, identity: { ...runtimeDiagnostic.identity, build: 'stale' } },
      { ...runtimeDiagnostic, ortVersion: 'stale' },
      { ...runtimeDiagnostic, origin: 'https://elsewhere.invalid' },
      { ...runtimeDiagnostic, backend: 'Asyncify' },
    ]) {
      const job = { kind: 'embedding', inputs: {}, backend: 'JSPI', runtimeDiagnostic: diagnostic }
      await run(job, [], 'rejected').then(() => errors.push('accepted'), error => errors.push(error.message))
    }
    const earlyError = await generateDiagnostic('test', 1, 'JSPI', signal, report, undefined, undefined,
      undefined, undefined, undefined).then(() => 'accepted', error => error.message)
    const aborted = new AbortController()
    const cancelled = workerRunner(aborted.signal, (phase) => {
      if (phase.endsWith('Worker 生成')) aborted.abort()
    })
    const abortError = await cancelled({ kind: 'runtime-probe', backend: 'Asyncify' }, [], 'cancelled')
      .then(() => 'accepted', error => error.name)
    const retry = await run({ kind: 'runtime-probe', backend: 'JSPI' }, [], 'retry')

    const native = []
    for (const [backend, fail] of [['JSPI', true], ['JSPI', false], ['Asyncify', false]]) {
      const src = new URL('/runtime-lifecycle-test.worker.js', location.href)
      src.search = new URLSearchParams({ backend, fail })
      const worker = new Worker(src, { type: 'module' })
      let timeout
      try {
        native.push(await new Promise((resolve, reject) => {
          timeout = setTimeout(() => reject(new Error(backend + ' runtime test timed out')), 30_000)
          worker.onmessage = ({ data }) => resolve(data)
          worker.onerror = event => reject(new Error(event.message || 'runtime test worker failed'))
        }))
      } finally {
        clearTimeout(timeout)
        worker.terminate()
      }
    }
    return { errors, earlyError, abortError, retry: retry.environment, native, events }
  })
  await page.unroute(workerRoute)
  assert.equal(results.errors.length, 5)
  for (const error of results.errors) assert.match(error, /診断が必要|識別情報が不一致/)
  assert.match(results.earlyError, /診断が必要/)
  assert.equal(results.abortError, 'AbortError')
  assert.equal(results.retry.supported, true)
  assert.equal(results.events.filter(({ phase }) => phase === 'rejected · Worker 終了要求完了').length, 5)
  for (const value of results.native) {
    assert(value.shared)
    assert.match(value.mismatch, /異なる ORT 構成/)
    assert.equal(value.attemptedBeforeCreate, 0)
    assert.equal(value.ort.moduleLoads, 1)
    assert.equal(value.ort.smallProbeSessionCreates, 0)
    assert.equal(value.ort.modelSessionCreates, 1)
    assert(value.ort.wasmInstantiationAttemptsObserved >= 1)
  }
  assert(results.native[0].failure)
  assert.equal(results.native[0].ort.wasmInstancesObserved, 0)
  assert.equal(results.native[0].state, 'failed')
  assert.match(results.native[0].retryError, /別の Worker/)
  for (const value of results.native.slice(1)) {
    assert.equal(value.ort.wasmInstancesObserved, 1)
    assert.equal(value.state, 'released')
    assert.equal(value.output, 5)
  }
  console.log('PASS: distinct diagnostic and model sessions, identity rejection, initialization failure, and fresh Worker retry')
}

async function compareBrowserHead(page) {
  await page.goto(dev + '@vite/client')
  const fixture = require('./head-fixture.json')
  const results = await page.evaluate(async sample => {
    const { splitOutputHead } = await import('/src/inference/threeStage/outputHead.ts')
    const { sequential } = await import('/src/inference/threeStage/sequential.ts')
    const { workerRunner } = await import('/src/inference/threeStage/workerRunner.ts')
    const { float32, transferList } = await import('/src/inference/threeStage/tensors.ts')
    const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0))
    const split = await splitOutputHead(decode(sample.full), decode(sample.before[2].graph),
      sample.before[2], '/model/layers.31/')
    const before = sample.before
    const after = [...before.slice(0, 2), ...split.map(({ part, graph }) =>
      ({ ...part, graph: btoa(String.fromCharCode(...new Uint8Array(graph))) }))]
    const tensor = values => float32(values, [1, 4])
    const input = () => ({ x: tensor([1, 2, 3, 4]), kv: tensor([0, 0, 0, 0]), linear: tensor([1, 1, 1, 1]) })
    const results = []
    for (const backend of ['Asyncify', 'JSPI']) {
      const events = []
      const run = workerRunner(new AbortController().signal, phase => events.push(phase))
      const execute = async (graph, inputs, transfer, label) => {
        const result = await run({ kind: 'fixture', graph, weights: sample.weights, inputs, backend }, transfer, label)
        const phases = ['セッション解放完了', 'GPU Queue Drain 開始', 'GPU Queue Drain 完了',
          'GPU デバイス破棄要求完了', 'Worker 終了要求完了']
        const actual = events.filter(phase => phases.some(name => phase === label + ' · ' + name))
        if (JSON.stringify(actual) !== JSON.stringify(phases.map(name => label + ' · ' + name))) {
          throw new Error('解放順序の不一致: ' + label + ' ' + actual.join(', '))
        }
        return result.packets
      }
      const original = input()
      const reference = await execute(sample.full, original, transferList(original), 'reference')
      const oldResult = await sequential(before, input(), (step, feeds, transfer) =>
        execute(step.graph, feeds, transfer, 'before ' + step.stage))
      const newResult = await sequential(after, input(), (step, feeds, transfer) =>
        execute(step.graph, feeds, transfer, 'after ' + step.stage))
      const flatten = packets => sample.originalOutputs.map(name => ({
        type: packets[name].type, dims: packets[name].dims, values: Array.from(new Float32Array(packets[name].buffer)),
      }))
      results.push({ backend, reference: flatten(reference), before: flatten(oldResult), after: flatten(newResult) })
    }
    return results
  }, fixture)
  for (const { backend, reference, before, after } of results) {
    assert.deepEqual(before, reference, backend)
    assert.deepEqual(after, reference, backend)
  }
  console.log('PASS: browser JSPI and Asyncify Head split equals the complete graph with release before each next Worker')
}

async function checkHeadCertification(page) {
  await page.goto(dev + '@vite/client')
  const results = await page.evaluate(async () => {
    const { realStage } = await import('/src/inference/threeStage/realStage.ts')
    const reports = []
    const stage = realStage(3, new AbortController().signal, phase => reports.push(phase))
    const reject = async request => {
      try { await stage.execute(request); return 'accepted' }
      catch (error) { return error.message }
    }
    const graph = new ArrayBuffer(8)
    const unverified = await reject({ action: 'begin', runId: 1, target: 4, splitHead: true, graph })
    const corrupt = await reject({ action: 'certify-head', runId: 2, graph })
    const retry = await reject({ action: 'begin', runId: 3, target: 4, splitHead: true, graph })
    return { unverified, corrupt, retry, reports, active: stage.active() }
  })
  assert.match(results.unverified, /検証/)
  assert.match(results.corrupt, /SHA-256/)
  assert.match(results.retry, /検証/)
  assert.deepEqual(results.reports, [])
  assert.equal(results.active, false)
  console.log('PASS: execution-side Head rejects unverified and corrupt graphs before opening a session')
}

async function checkHeadDiagnosticWithoutCache(page) {
  const modelRequests = []
  page.on('request', request => {
    if (new URL(request.url()).hostname === 'huggingface.co') modelRequests.push(request.url())
  })
  await page.goto(base)
  await page.getByRole('button', { name: '推論検証', exact: true }).click()
  await page.getByRole('button', { name: '1. 三段階推論実験', exact: true }).click()
  await page.getByRole('button', { name: 'Output Head 分離とメモリ予算を確認' }).click()
  await page.waitForFunction(() => {
    const journal = JSON.parse(localStorage.getItem('axforge-three-stage-v1'))
    return journal?.check === 'head' && journal.outcome === 'failed'
  })
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('axforge-three-stage-v1')))
  assert.match(saved.error, /キャッシュ/)
  assert(saved.events.some(event => event.phase.includes('Output Head 診断')))
  assert(!saved.events.some(event => /ORT 構成|推論開始/.test(event.phase)))
  assert.deepEqual(modelRequests, [])
  assert(await page.getByRole('button', { name: '6. 実 4B 1 トークン', exact: true }).isDisabled())
  console.log('PASS: read-only Head diagnostics persist missing-cache failure without inference or model download')
}

async function main() {
  const browser = process.env.TEST_BROWSER === 'webkit' ? await webkit.launch() : await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'],
  })
  try {
    const page = await browser.newPage()
    await page.goto(base)
    await checkProductionWorker(page)
    await checkIdentityRejection(page)
    if (process.env.TEST_BROWSER !== 'webkit') {
      await checkRuntimeLifecycle(page)
      await compareBrowserHead(page)
    }
    await checkHeadCertification(page)
    await checkHeadDiagnosticWithoutCache(page)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
