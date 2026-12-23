// Compare the production Worker with the same fixture on the main baseline.
const assert = require('node:assert/strict')
const { readdirSync } = require('node:fs')
const { chromium } = require('playwright')
const sample = require('./head-fixture.json')

async function collect(browser, url, dist, expectedMode, modes = [undefined]) {
  const workers = readdirSync(dist + '/assets').filter(name => /^stage\.worker-.*\.js$/.test(name))
  assert.equal(workers.length, 1)
  const page = await browser.newPage()
  try {
    await page.goto(url)
    const values = await page.evaluate(async ({ fixture, entry, modes }) => {
      const results = []
      for (const [backend, storageBufferCacheMode] of ['Asyncify', 'JSPI'].flatMap(backend => modes.map(mode => [backend, mode]))) {
        const worker = new Worker(new URL('./assets/' + entry, location.href), { type: 'module' })
        const packet = values => ({ type: 'float32', dims: [1, 4], buffer: Float32Array.from(values).buffer })
        const inputs = { x: packet([1, 2, 3, 4]), kv: packet([0, 0, 0, 0]), linear: packet([1, 1, 1, 1]) }
        let timer
        try {
          const result = await new Promise((resolve, reject) => {
            const events = []
            timer = setTimeout(() => reject(new Error('fixture timeout: ' + backend)), 60_000)
            worker.onerror = event => reject(new Error(event.message))
            worker.onmessageerror = () => reject(new Error('Worker response could not be cloned'))
            worker.onmessage = ({ data }) => {
              if (data.identity) {
                worker.postMessage({ id: 'test', job: {
                  kind: 'fixture', backend, graph: fixture.full, weights: fixture.weights, inputs, storageBufferCacheMode,
                } }, Object.values(inputs).map(input => input.buffer))
              } else if (data.error) {
                resolve({ error: data.error, events })
              } else if (data.event) {
                events.push(data.event)
              } else {
                const packets = Object.fromEntries(Object.entries(data.result.packets).map(([name, value]) =>
                  [name, { type: value.type, dims: value.dims, bytes: Array.from(new Uint8Array(value.buffer)) }]))
                resolve({ packets, events })
              }
            }
          })
          results.push({ backend, storageBufferCacheMode, ...result })
        } finally {
          clearTimeout(timer)
          worker.terminate()
        }
      }
      return results
    }, { fixture: sample, entry: workers[0], modes })

    for (const { backend, storageBufferCacheMode, packets, events, error } of values) {
      if (error) {
        assert.equal(storageBufferCacheMode, 'disabled', backend + ': ' + error)
        assert.match(error, /used in submit while destroyed/i)
        const failure = events.find(event => event.phase === 'WebGPU ステージ計測').values
        assert.equal(failure.completed, false)
        assert.equal(failure.sessionsCreated, 1)
        assert.equal(failure.sessionsReleased, 1)
        console.log('GPU', backend, storageBufferCacheMode, error, JSON.stringify(failure))
        continue
      }
      const report = events.find(event => event.phase === 'CPU 出力回収完了')
      const bytes = Object.values(packets).reduce((sum, packet) => sum + packet.bytes.length, 0)
      assert(bytes > 0)
      assert.equal(report.values.bytes, bytes)
      const cleanup = events.findIndex(event => event.phase === 'Memory Sweeper · 解放処理結果' && event.values.completed)
      assert(cleanup > events.indexOf(report), backend + ' must clean up before returning transferred packets')
      if (expectedMode === 'direct') {
        const released = events.findIndex(event => event.phase === '推論 Tensor 解放完了')
        const sessionRelease = events.findIndex(event => event.phase === 'セッション解放開始')
        assert(released > events.indexOf(report) && sessionRelease > released)
        assert.equal(events[released].values.count, 6)
        assert.equal(report.values.copyCount, 0)
        assert.equal(report.values.transferBytes, bytes)
        assert.equal(report.values.transferMode, 'direct')
        assert.equal(report.values.copiedBytes, 0)
        assert.equal(report.values.avoidedCopyBytes, bytes)
        assert.equal(report.values.directOutputs, Object.keys(packets).length)
        const gpu = events.find(event => event.phase === 'WebGPU ステージ計測').values
        assert.equal(gpu.storageBufferCacheMode, storageBufferCacheMode ?? 'default')
        assert.equal(gpu.sessionsCreated, 1)
        assert.equal(gpu.sessionsReleased, 1)
        assert.equal(gpu.completed, true)
        assert(gpu.bindGroupsCreated > 0, 'ORT must use the observed GPUDevice')
        assert(gpu.queueSubmissions > 0, 'ORT commands must reach the drained GPUQueue')
        console.log('GPU', backend, JSON.stringify(gpu))
      }
      console.log(backend, expectedMode, bytes + ' bytes', report.values)
    }
    return values
  } finally {
    await page.close()
  }
}

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'],
  })
  try {
    const modes = [undefined, 'disabled', 'lazyRelease', 'simple', 'bucket']
    const after = await collect(browser, process.env.TEST_URL, process.env.TEST_STAGE_DIST, 'direct', modes)
    const before = await collect(browser, process.env.TEST_BASELINE_URL, process.env.TEST_BASELINE_STAGE_DIST, 'baseline')
    for (const { backend, packets, error } of after) {
      if (!error) assert.deepEqual(packets, before.find(value => value.backend === backend).packets)
    }
    console.log('PASS: old and new Worker output bytes match on JSPI and Asyncify for every successful cache mode')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
