// Run with the exact deployed parent build in dist and Playwright Chromium available.
const assert = require('node:assert/strict')
const { readdirSync } = require('node:fs')
const { chromium } = require('playwright')
const fixture = require('./head-fixture.json')
const identity = require('../dist/axforge-build.json')
const base = 'https://axsisaxsis0807.github.io/AxForge/'
const entry = readdirSync('dist/assets').find(name => /^stage\.worker-.*\.js$/.test(name))
assert(entry)

async function compareHead(page) {
  const outcomes = await page.evaluate(async ({ entry, fixture, identity }) => {
    const input = values => ({ type: 'float32', dims: [1, 4], buffer: Float32Array.from(values).buffer })
    const inputs = () => ({ x: input([1, 2, 3, 4]), kv: input([0, 0, 0, 0]), linear: input([1, 1, 1, 1]) })
    const run = (graph, feeds, backend) => new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./assets/' + entry, location.href), { type: 'module' })
      const timeout = setTimeout(() => finish(new Error('Worker timeout')), 30000)
      function finish(error, result) {
        clearTimeout(timeout)
        worker.terminate()
        if (error) reject(error)
        else resolve(result)
      }
      const id = crypto.randomUUID()
      worker.onerror = event => finish(new Error(event.message))
      worker.onmessage = ({ data }) => {
        if (data.identity) {
          const { build, protocol } = data.identity
          if (build !== identity.build || protocol !== identity.protocol) {
            finish(new Error('Published Worker build/protocol mismatch: ' + JSON.stringify({ build, protocol })))
            return
          }
          worker.postMessage({ id, job: { kind: 'fixture', graph, weights: fixture.weights, inputs: feeds, backend } })
        }
        if (data.id !== id) return
        if (data.error) finish(new Error(data.error))
        if (data.result) finish(undefined, data.result.packets)
      }
    })
    const results = []
    const summary = packets => fixture.originalOutputs.map(name => {
      const { type, dims, buffer } = packets[name]
      return { type, dims, values: Array.from(new Float32Array(buffer)) }
    })
    for (const backend of ['JSPI', 'Asyncify']) {
      const reference = summary(await run(fixture.full, inputs(), backend))
      const layouts = []
      for (const stages of [fixture.before, fixture.after]) {
        const values = inputs()
        for (const stage of stages) {
          const feeds = Object.fromEntries(stage.inputs.map(({ name }) => [name, values[name]]))
          Object.assign(values, await run(stage.graph, feeds, backend))
        }
        layouts.push(summary(values))
      }
      results.push({ reference, layouts })
    }
    return results
  }, { entry, fixture, identity })
  for (const { reference, layouts } of outcomes) {
    assert(reference.every(tensor => tensor.values.every(Number.isFinite)))
    for (const layout of layouts) assert.deepEqual(layout, reference)
  }
  console.log('PASS: published Worker matches original and split logits / state in JSPI and Asyncify')
}

async function main() {
  const browser = await chromium.launch({ channel: 'chromium',
    args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] })
  try {
    const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] })
    await page.goto(base)
    await compareHead(page)
    await page.getByRole('button', { name: '推論検証', exact: true }).click()
    await page.getByRole('button', { name: '1. 三段階推論実験', exact: true }).click()
    const model = page.getByRole('region', { name: '三段階推論実験' })
    const requests = []
    page.on('request', request => {
      if (new URL(request.url()).hostname === 'huggingface.co') requests.push(request.url())
    })
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1', { create: true })
      const handle = await directory.getFileHandle('pages-smoke-sentinel', { create: true })
      const writer = await handle.createWritable()
      await writer.write('keep')
      await writer.close()
    })
    await model.getByRole('button', { name: 'Output Head 分離とメモリ予算を確認' }).click()
    await page.waitForFunction(() => {
      const journal = JSON.parse(localStorage.getItem('axforge-three-stage-v1'))
      return journal?.check === 'head' && journal.outcome === 'failed' && /キャッシュ/.test(journal.error)
    })
    assert.deepEqual(requests, [])
    assert(await model.getByRole('button', { name: /^6\./ }).isDisabled())
    await model.getByRole('button', { name: /^8\. Cross-Site/ }).click()
    const panel = page.getByRole('region', { name: '別サイト iframe 診断' })
    const childC = process.env.VITE_IFRAME_STAGE_C_URL
    if (childC) assert.equal(await panel.getByRole('textbox', { name: 'Stage 3 URL' }).inputValue(), childC)
    await panel.getByRole('button', { name: /^9\./ }).click()
    await panel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    if (childC) assert.equal(new URL(await page.locator('iframe[title="AxForge Stage 3"]').getAttribute('src')).origin, new URL(childC).origin)
    for (const stage of [1, 2, 3]) {
      const status = panel.getByText(new RegExp('^Stage ' + stage + ' · .*プロトコル '))
      assert((await status.textContent()).includes('プロトコル ' + identity.protocol + ' · ' + identity.build))
    }
    await panel.getByRole('button', { name: /^10\./ }).click()
    await panel.getByText('小型比較合格 · 出力 8, 11, 14, 17', { exact: true }).waitFor({ timeout: 45000 })
    await panel.getByRole('button', { name: /^12\./ }).click()
    await panel.getByText('iframe 診断ログをコピーしました。').waitFor()
    const { log } = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
    assert.deepEqual(log.filter(({ phase }) => / · (iframe 読み込み開始|ready 受信完了)$/.test(phase))
      .map(({ phase }) => phase), [1, 2, 3].flatMap(stage => [
      'Stage ' + stage + ' · iframe 読み込み開始', 'Stage ' + stage + ' · ready 受信完了',
    ]))
    await panel.getByRole('button', { name: /^9a\./ }).click()
    await panel.getByText(/JSPI 利用可能.*Asyncify 利用可能/).first().waitFor({ timeout: 90000 })
    console.log('PASS: published parent, Stage 1–3 and runtime Workers use build', identity.build, 'protocol', identity.protocol)
    await panel.getByRole('combobox', { name: /外部重みの供給経路/ }).selectOption('A')
    const budget = panel.getByRole('spinbutton', { name: /メモリ予算/ })
    await panel.getByRole('spinbutton', { name: /安全余裕/ }).fill('0')
    await budget.fill('0.001')
    await panel.getByRole('button', { name: /^14\./ }).click()
    await panel.getByRole('alert').filter({ hasText: '管理対象メモリが予算を超えます' }).waitFor()
    await budget.fill('32')
    await panel.getByRole('button', { name: /^14\./ }).click()
    await panel.getByRole('status').filter({ hasText: /重み供給・分散初期化合格.*8, 11, 14, 17/ }).waitFor({ timeout: 45000 })
    assert(await panel.getByRole('button', { name: /^15\./ }).isDisabled())
    await panel.getByRole('button', { name: /^11\./ }).click()
    await page.waitForFunction(() => !document.querySelector('iframe[src*="iframe-stage.html"]'))
    assert.equal(await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1')
      return (await (await directory.getFileHandle('pages-smoke-sentinel')).getFile()).text()
    }), 'keep')
    console.log('PASS: ordered iframe setup, runtime probes, diagnosis failure gate, budget refusal, release and OPFS retention')
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
