// Run against npm run preview -- --base=/AxForge/ with Playwright available on NODE_PATH.
const assert = require('node:assert/strict')
const { chromium, webkit } = require('playwright')
const base = process.env.TEST_URL ?? 'http://127.0.0.1:4173/AxForge/'
const revision = 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624'
const cacheName = 'axforge-qwen35-4b-onnx-v1'
const assets = {
  'config.json': JSON.stringify({
    model_type: 'qwen3_5', architectures: ['Qwen3_5ForConditionalGeneration'],
    text_config: { model_type: 'qwen3_5_text', num_hidden_layers: 1, hidden_size: 4, num_attention_heads: 1, num_key_value_heads: 1 },
  }),
  'tokenizer.json': JSON.stringify({
    version: '1.0', truncation: null, padding: null, added_tokens: [], normalizer: null,
    pre_tokenizer: null, post_processor: null, decoder: null,
    model: { type: 'WordLevel', vocab: { '[UNK]': 0, hello: 1 }, unk_token: '[UNK]' },
  }),
  'tokenizer_config.json': JSON.stringify({
    tokenizer_class: 'PreTrainedTokenizerFast', unk_token: '[UNK]', chat_template: '{{ messages[0].content }}',
  }),
  'onnx/decoder_model_merged_q4f16.onnx': 'test marker, not a model',
}

const gpuFixture = `
Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({
  features: new Set(['shader-f16']),
  limits: { maxBufferSize: 2**30, maxStorageBufferBindingSize: 2**30, maxStorageBuffersPerShaderStage: 44 },
  requestDevice: async () => { throw Error('fixture reached GPU after tokenizer'); }
}) } });
`

const workerPattern = '**/assets/inference.worker-*.js'
const autoWorkerPattern = '**/assets/autoDiagnostic.worker-*.js'
const autoJournalKey = 'axforge-auto-diagnostics-v1'
const lowChecks = ['webgpu', 'gpu-limits', 'gpu-allocation', 'wasm', 'jspi', 'asyncify', 'opfs',
  'tensor-range', 'config', 'tokenizer', 'onnx']
const expectedProgress = `低負荷検査の記録 ${lowChecks.length} / ${lowChecks.length}`

async function withPage(browser, task, { fixture = '', seed = true, intercept, autoFixture, modelAssets = assets } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  try {
    const requests = []
    await context.route('https://huggingface.co/**', (route) => {
      requests.push(route.request().url())
      return route.abort()
    })
    await context.route(workerPattern, async (route) => {
      const response = await route.fetch()
      const snippet = intercept?.() ?? fixture
      await route.fulfill({ response, body: gpuFixture + snippet + '\n' + await response.text() })
    })
    if (autoFixture) {
      await context.route(autoWorkerPattern, async (route) => {
        const response = await route.fetch()
        await route.fulfill({ response, body: (typeof autoFixture === 'function' ? autoFixture() : autoFixture) + '\n' + await response.text() })
      })
    }
    const page = await context.newPage()
    page.setDefaultTimeout(10_000)
    await page.goto(base)
    if (seed) {
      await page.evaluate(async ({ assets, cacheName, revision }) => {
        const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(cacheName, { create: true })
        async function write(name, text) {
          const handle = await directory.getFileHandle(name, { create: true })
          const writer = await handle.createWritable()
          await writer.write(typeof text === 'string' ? text : Uint8Array.from(text))
          await writer.close()
        }
        const files = {}
        for (const [path, text] of Object.entries(assets)) {
          files[path] = typeof text === 'string' ? new TextEncoder().encode(text).length : text.length
          await write(revision + '-' + path.replace('/', '~'), text)
        }
        await write('manifest.json', JSON.stringify({ revision, files }))
      }, { assets: modelAssets, cacheName, revision })
    }
    await task({ page, context })
    assert.deepEqual(requests, [])
  } finally {
    await context.unrouteAll({ behavior: 'wait' })
    await context.close()
  }
}

async function openDiagnostics(page) {
  await page.getByRole('button', { name: '推論検証', exact: true }).click()
  return page.getByRole('dialog', { name: 'ローカル推論検証' })
}
const load = (dialog) => dialog.getByRole('button', { name: 'モデルを読み込む' })
const alert = (dialog, hasText) => dialog.getByRole('alert').filter({ hasText }).waitFor()

async function assertCache(page) {
  assert.equal(await page.evaluate(async ({ cacheName, revision }) => {
    const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(cacheName)
    return (await (await directory.getFileHandle(revision + '-onnx~decoder_model_merged_q4f16.onnx')).getFile()).text()
  }, { cacheName, revision }), assets['onnx/decoder_model_merged_q4f16.onnx'])
}

async function acquire(page, name) {
  await page.evaluate((name) => new Promise((ready, reject) => {
    navigator.locks.request(name, () => new Promise((release) => {
      window.releaseFixtureLock = release
      ready()
    })).catch(reject)
  }), name)
}

const loadStall = `
const originalGetFile = FileSystemFileHandle.prototype.getFile;
FileSystemFileHandle.prototype.getFile = function() {
  if (this.name.endsWith('-tokenizer.json')) return new Promise(() => {});
  return originalGetFile.call(this);
};
`

async function openAutoDiagnostics(page) {
  const dialog = await openDiagnostics(page)
  await dialog.getByRole('button', { name: '自動診断モード', exact: true }).click()
  return dialog.getByRole('region', { name: '自動診断モード' })
}

function journal(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key)), autoJournalKey)
}

async function automaticDiagnostics(browser) {
  const stallFull = `
    addEventListener('message', (event) => {
      if (event.data.command?.action !== 'load') return;
      event.stopImmediatePropagation();
      const { id } = event.data;
      postMessage({ type: 'stage', id, at: Date.now(), stage: 'onnx' });
      postMessage({ type: 'initialization-trace', id, trace: {
        lastStarted: { stage: 'session-create', at: Date.now(), source: 'measured' },
        stages: {}, unavailable: []
      } });
      postMessage({ type: 'weights', id, progress: {
        method: 'whole', total: 16, unique: 8, cumulative: 12, ranges: 2, maxBuffer: 4
      } });
    });
  `
  await withPage(browser, async ({ page, context }) => {
    // Capture the UI's clipboard output without browser-specific permission grants.
    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (text) => { window.copiedDiagnosticReport = text },
      } })
    })
    let panel = await openAutoDiagnostics(page)
    const full = panel.getByRole('button', { name: '実 4B 初期化（標準）を開始' })
    assert.equal(await full.isEnabled(), false)
    await panel.getByRole('button', { name: '低負荷検査を開始' }).click()
    await panel.getByText(expectedProgress, { exact: true }).waitFor({ timeout: 60_000 })
    const before = await journal(page)
    assert.deepEqual(before.entries.map(({ check }) => check), lowChecks)
    const traceFor = (check) => before.entries.find((entry) => entry.check === check)
      .samples.filter((sample) => sample.stage === 'ONNX 初期化の詳細計測')
    const snapshots = traceFor('asyncify')
    assert.equal(snapshots.length, 1)
    const trace = snapshots[0].values.trace
    assert(trace.stages['wasm-instantiate'].count > 0)
    assert(trace.stages['wasm-acquire'].count > 0)
    assert(trace.memory.currentBytes > 0)
    assert(trace.stages['session-create'].lastFinish.at >= trace.stages['session-create'].lastStart.at)
    assert(trace.stages['initialization-release'].count > 0)
    assert.equal(traceFor('tensor-range')[0].values.trace.stages['tensor-range'].maxBytes, 4)
    assert.equal(traceFor('tensor-range')[0].values.trace.stages['tensor-range'].lastFinish.fields.offset, 4)
    assert(JSON.stringify(trace).length < 20_000)
    for (const check of ['wasm', 'asyncify', 'opfs', 'tensor-range', 'config', 'tokenizer']) {
      const entry = before.entries.find((item) => item.check === check)
      assert.equal(entry.outcome, 'success', JSON.stringify(entry))
      assert(entry.samples.length >= 2)
    }
    if (process.env.TEST_SOFTWARE_WEBGPU) {
      const gpu = traceFor('gpu-allocation')[0].values.trace.gpu
      assert.equal(gpu.maxRequestedBytes, 4)
      assert.equal(gpu.queueWriteBytes, 4)
      assert.equal(gpu.submittedStagingCopyBytes, 4)
      assert.equal(gpu.peakBytesWithoutObservedDestroy, 8)
      assert.equal(gpu.bytesWithoutObservedDestroy, 0)
      for (const check of ['jspi', 'onnx']) {
        const entry = before.entries.find((item) => item.check === check)
        assert.equal(entry.outcome, 'success', JSON.stringify(entry))
        assert.equal(entry.samples.at(-1).values.output, 5)
      }
    }
    assert(before.entries.every((entry) => entry.finishedAt >= entry.startedAt))
    await full.click()
    await page.waitForFunction((key) => JSON.parse(localStorage.getItem(key))
      ?.entries.at(-1)?.samples.some((sample) => sample.values?.cumulative === 12), autoJournalKey)
    const active = (await journal(page)).entries.at(-1)
    assert.equal(active.outcome, undefined)

    // A second tab can see live records but cannot run competing diagnostics.
    const other = await context.newPage()
    await other.goto(base)
    const otherPanel = await openAutoDiagnostics(other)
    await otherPanel.getByText(/別のタブで実行中/).waitFor()
    assert.equal(await otherPanel.getByRole('button', { name: '低負荷検査を新規実行' }).isEnabled(), false)

    // Discard the running page without using the app's interruption action.
    await page.close()
    await other.reload()
    panel = await openAutoDiagnostics(other)
    await panel.getByText('実 4B 初期化（標準） · 完了記録なし（原因不明）', { exact: true }).waitFor()
    assert.equal(await panel.getByRole('button', { name: '実 4B 初期化（標準）を開始' }).isEnabled(), false)
    assert.equal(await panel.getByRole('button', { name: '実 4B 初期化（超低メモリ）を開始' }).isEnabled(), true)
    await panel.getByRole('button', { name: '自動診断結果をコピー' }).click()
    const report = await other.evaluate(() => JSON.parse(window.copiedDiagnosticReport))
    const recovered = report.entries.at(-1)
    assert.equal(report.lastStarted, '4b-standard')
    assert.equal(report.lastFinished, 'onnx')
    assert.equal(report.ramUsage, '計測不能')
    assert.equal(recovered.outcome, 'missing')
    assert.equal(recovered.finishedAt, undefined)
    assert.deepEqual(recovered.samples, active.samples)
    assert.equal(recovered.samples.find((sample) => sample.values?.trace).values.trace.lastStarted.stage, 'session-create')
    assert.equal((await journal(other)).entries.length, lowChecks.length + 1)
    await assertCache(other)
  }, { fixture: stallFull })

  await withPage(browser, async ({ page }) => {
    const panel = await openAutoDiagnostics(page)
    await page.clock.install()
    await panel.getByRole('button', { name: '低負荷検査を開始' }).click()
    await panel.getByText(/実行中 WebGPU/).waitFor()
    await page.clock.runFor(91_000)
    await panel.getByText('WebGPU · タイムアウト', { exact: true }).waitFor()
    await panel.getByText(/実行中 WASM/).waitFor()
    await panel.getByRole('button', { name: '自動診断を中断' }).click()
    await panel.getByText('WASM · 中断', { exact: true }).waitFor()
    await page.reload()
    const restored = await openAutoDiagnostics(page)
    await restored.getByText(`低負荷検査の記録 4 / ${lowChecks.length}`, { exact: true }).waitFor()
    assert.equal((await journal(page)).entries.length, 4)
    await restored.getByRole('button', { name: '未実行の低負荷検査を再開' }).click()
    await restored.getByText(expectedProgress, { exact: true }).waitFor()
    const entries = (await journal(page)).entries
    assert.deepEqual(entries.map(({ outcome }) => outcome), [
      'timeout', 'success', 'success', 'interrupted', 'unmeasurable', 'failed', 'success', 'success', 'success', 'success', 'success',
    ])
    await assertCache(page)
  }, { autoFixture: `
    addEventListener('message', (event) => {
      event.stopImmediatePropagation();
      const check = event.data;
      if (check === 'webgpu' || check === 'wasm') return;
      const outcome = check === 'jspi' ? 'unmeasurable' : check === 'asyncify' ? 'failed' : 'success';
      postMessage({ result: { outcome } });
    });
  ` })

  if (!process.env.TEST_SOFTWARE_WEBGPU) return
  let injectGpuLoss = false
  await withPage(browser, async ({ page }) => {
    const panel = await openAutoDiagnostics(page)
    await panel.getByRole('button', { name: '低負荷検査を開始' }).click()
    await panel.getByText(expectedProgress, { exact: true }).waitFor({ timeout: 60_000 })
    const entries = (await journal(page)).entries
    const results = Object.fromEntries(entries.map((entry) => [entry.check, entry.samples.at(-1)?.values?.failureKind]))
    assert.equal(results.webgpu, 'webgpu-unavailable')
    assert.equal(results['gpu-limits'], 'gpu-buffer-limit')
    assert.equal(results['gpu-allocation'], 'allocation-failed', JSON.stringify(entries.find(({ check }) => check === 'gpu-allocation')))
    assert.equal(results.wasm, 'wasm-initialization')
    assert.equal(results.jspi, 'jspi-unavailable')
    assert.equal(results.opfs, 'opfs-read')
    assert.equal(results['tensor-range'], 'tensor-range-probe-failed')
    assert.equal(results.onnx, 'onnx-incompatible')
    assert.match(entries.find(({ check }) => check === 'onnx').detail, /XXX/)
    await assertCache(page)
    injectGpuLoss = true
    await panel.getByRole('button', { name: '低負荷検査を新規実行' }).click()
    await page.waitForFunction(({ key, at }) => JSON.parse(localStorage.getItem(key)).entries[0].startedAt > at,
      { key: autoJournalKey, at: entries[0].startedAt })
    await panel.getByText(expectedProgress, { exact: true }).waitFor({ timeout: 60_000 })
    const loss = (await journal(page)).entries.find(({ check }) => check === 'gpu-allocation')
    assert.equal(loss.samples.at(-1).values.failureKind, 'gpu-device-lost')
  }, { autoFixture: () => `
    let activeProbe;
    addEventListener('message', ({data}) => { activeProbe = data; });
    const originalInstantiate = WebAssembly.instantiate;
    WebAssembly.instantiate = (...args) => activeProbe === 'wasm'
      ? Promise.reject(new WebAssembly.CompileError('injected compile failure')) : originalInstantiate(...args);
    Object.defineProperty(WebAssembly, 'Suspending', { value: undefined });
    const read = FileSystemSyncAccessHandle.prototype.read;
    FileSystemSyncAccessHandle.prototype.read = function (...args) {
      if (activeProbe === 'opfs') throw Error('injected OPFS read failure');
      return read.apply(this, args);
    };
    const decode = atob;
    globalThis.atob = (value) => {
      const decoded = decode(value);
      if (activeProbe === 'onnx' && value.startsWith('CAg6hAEKDgoBeAoBdxIBeSIDQWRk')) return decoded.replace('Add', 'XXX');
      if (activeProbe === 'tensor-range' && value.startsWith('CAg6hAEKDgoBeAoBdxIBeSIDQWRk')) return decoded.replace('length\x12\x014', 'length\x12\x018');
      return decoded;
    };
    const nativeGpu = navigator.gpu;
    Object.defineProperty(navigator, 'gpu', { get() {
      if (activeProbe === 'webgpu') return undefined;
      if (activeProbe === 'gpu-limits') return { requestAdapter: async () => ({ limits: {
        maxBufferSize: 16, maxStorageBufferBindingSize: 16, maxStorageBuffersPerShaderStage: 1
      } }) };
      if (activeProbe === 'gpu-allocation') return { requestAdapter: async () => ({
        requestDevice: async () => ({
          queue: { writeBuffer() {} }, createBuffer: ({size}) => ({ size, destroy() {} }),
          addEventListener() {}, removeEventListener() {},
          lost: ${injectGpuLoss ? "Promise.resolve({ reason: 'unknown', message: 'injected GPU loss' })" : 'new Promise(() => {})'},
          destroy() {}, pushErrorScope() {},
          popErrorScope: () => ${injectGpuLoss ? 'new Promise(() => {})' : "Promise.resolve({ message: 'injected GPUOutOfMemoryError' })"}
        })
      }) };
      return nativeGpu;
    } });
  ` })

}

// The one-element Add fixture from ortRuntime, with the external initializer location set to the SDK shard name.
function graphFor(shard) {
  const graph = Buffer.from('CAg6hAEKDgoBeAoBdxIBeSIDQWRkEhJheGZvcmdlLWpzcGktc21va2UqPAgBEAFCAXdqFwoIbG9jYXRpb24SC3dlaWdodHMuYmluagsKBm9mZnNldBIBNGoLCgZsZW5ndGgSATRwAVoPCgF4EgoKCAgBEgQKAggBYg8KAXkSCgoICAESBAoCCAFCAhAN', 'base64')
  const marker = Buffer.from('weights.bin')
  const offset = graph.indexOf(marker)
  const delta = shard.length - marker.length
  for (const sizeOffset of [3, graph.indexOf(Buffer.from([42, 60])) + 1, offset - 13, offset - 1]) {
    graph[sizeOffset] += delta
  }
  return Array.from(Buffer.concat([graph.subarray(0, offset), Buffer.from(shard), graph.subarray(offset + marker.length)]))
}

async function smallSessionsThroughAxForge(browser) {
  const config = JSON.parse(assets['config.json'])
  config.text_config.layer_types = ['full_attention']
  config['transformers.js_config'] = { use_external_data_format: true }
  const modelAssets = { ...assets, 'config.json': JSON.stringify(config) }
  for (const name of ['embed_tokens_q4f16', 'decoder_model_merged_q4f16']) {
    const shard = name + '.onnx_data'
    modelAssets['onnx/' + name + '.onnx'] = graphFor(shard)
    modelAssets['onnx/' + shard] = [0, 0, 0, 0, 0, 0, 0, 64] // float32 2 at offset 4.
  }
  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    const mode = dialog.getByRole('combobox', { name: /初期化設定/ })
    const release = dialog.getByRole('button', { name: 'モデルを解放' })
    for (const path of ['standard', 'opfs', 'no-folding', 'ultra-low-memory']) {
      await mode.selectOption(path)
      await load(dialog).click()
      await page.waitForFunction(() => Array.from(document.querySelectorAll('dialog button'))
        .some((button) => button.textContent === 'モデルを解放' && !button.disabled) ||
        document.querySelector('dialog .diagnostic-error'))
      assert.equal(await dialog.locator('.diagnostic-error').count(), 0, await dialog.locator('.diagnostic-error').allTextContents())
      await release.click()
    }
    await page.evaluate((key) => {
      localStorage.setItem(key, JSON.stringify({ version: 1, entries: [
        { check: '4b-standard', build: 'Part 1', startedAt: Date.now(), samples: [], elapsedMs: 100 },
      ] }))
    }, autoJournalKey)
    await dialog.getByRole('button', { name: '自動診断モード', exact: true }).click()
    const panel = dialog.getByRole('region', { name: '自動診断モード' })
    await panel.getByRole('button', { name: '低負荷検査を開始' }).click()
    await panel.getByText(expectedProgress, { exact: true }).waitFor({ timeout: 60_000 })
    for (const name of ['標準', '超低メモリ']) {
      await panel.getByRole('button', { name: `実 4B 初期化（${name}）を開始` }).click()
      await panel.getByText(`実 4B 初期化（${name}） · 成功`, { exact: true }).waitFor()
      const entry = (await journal(page)).entries.at(-1)
      const trace = entry.samples.find((sample) => sample.values?.trace).values.trace
      assert.equal(trace.stages['session-create'].count, name === '標準' ? 2 : 3)
      assert.equal(trace.stages['graph-read'].count, 2)
      if (name === '超低メモリ') assert.equal(trace.stages['tensor-range'].maxBytes, 4)
      else assert.equal(trace.stages['external-read'].count, 2)
    }
    const old = (await journal(page)).entries.find((entry) => entry.build === 'Part 1')
    assert.equal(old.outcome, 'missing')
  }, { modelAssets, fixture: `
    const gpu = Object.getOwnPropertyDescriptor(WorkerNavigator.prototype, 'gpu').get.call(navigator);
    Object.defineProperty(navigator, 'gpu', { value: {
      async requestAdapter(options) {
        const adapter = await gpu.requestAdapter(options);
        return {
          features: new Set([...adapter.features, 'shader-f16']),
          limits: adapter.limits,
          requestDevice: (options) => adapter.requestDevice({
            ...options, requiredFeatures: options.requiredFeatures.filter((name) => name !== 'shader-f16')
          })
        };
      }
    } });
  ` })
}

async function run(browser) {
  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    await dialog.getByText('待機中', { exact: true }).waitFor()
    assert(await load(dialog).isDisabled())
  }, { seed: false })

  await withPage(browser, async ({ page }) => {
    await page.evaluate(async (cacheName) => {
      const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(cacheName)
      await directory.removeEntry('manifest.json')
    }, cacheName)
    const dialog = await openDiagnostics(page)
    await dialog.getByText('待機中', { exact: true }).waitFor()
    assert(await load(dialog).isDisabled())
    await assertCache(page)
  })

  await withPage(browser, async ({ page }) => {
    await page.clock.install()
    const dialog = await openDiagnostics(page)
    await dialog.getByText('環境確認中', { exact: true }).waitFor()
    await page.clock.runFor(12_000)
    await alert(dialog, 'Worker 起動: TimeoutError')
    assert(await load(dialog).isDisabled())
  }, { fixture: `addEventListener('message', e => {
    if (e.data.command?.action === 'inspect') e.stopImmediatePropagation();
  });` })

  for (const [lockName, label] of [
    ['axforge-qwen35-4b', 'キャッシュロック取得'],
    ['axforge-qwen35-4b-session', 'モデルセッションロック取得'],
  ]) {
    await withPage(browser, async ({ page }) => {
      await page.clock.install()
      const dialog = await openDiagnostics(page)
      await load(dialog).click()
      await dialog.getByText(label, { exact: true }).first().waitFor()
      await page.clock.runFor(17_000)
      await alert(dialog, label + ': TimeoutError')
      await assertCache(page)
    }, { fixture: `const locks = Object.getPrototypeOf(navigator.locks);
      const request = locks.request;
      locks.request = function(name, ...args) {
        if (name === '${lockName}') return new Promise(() => {});
        return request.call(this, name, ...args);
      };` })
  }

  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await alert(dialog, 'fixture reached GPU after tokenizer')
    await assertCache(page)
  })

  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    const mode = dialog.getByRole('combobox', { name: /初期化設定/ })
    const runtime = dialog.getByRole('combobox', { name: /WASM ランタイム/ })
    await mode.selectOption('ultra-low-memory')
    await load(dialog).click()
    await alert(dialog, 'fixture reached GPU after tokenizer')
    await dialog.getByText('この Worker は WebAssembly JSPI 非対応です。', { exact: true }).first().waitFor()
    assert(await runtime.isDisabled())
    await mode.selectOption('standard')
    await runtime.waitFor()
    assert.equal(await runtime.inputValue(), 'asyncify')
    await assertCache(page)
  }, { fixture: `Object.defineProperty(WebAssembly, 'Suspending', { value: undefined });` })

  for (const name of ['axforge-qwen35-4b', 'axforge-qwen35-4b-session']) {
    await withPage(browser, async ({ page, context }) => {
      const second = await context.newPage()
      await second.goto(base)
      await acquire(second, name)
      const dialog = await openDiagnostics(page)
      await load(dialog).click()
      await alert(dialog, '別のタブ')
      await second.evaluate(() => window.releaseFixtureLock())
      await load(dialog).click()
      await alert(dialog, 'fixture reached GPU after tokenizer')
      await assertCache(page)
    })
  }

  await withPage(browser, async ({ page }) => {
    await page.evaluate(async ({ cacheName, revision }) => {
      const directory = await (await navigator.storage.getDirectory()).getDirectoryHandle(cacheName)
      await directory.removeEntry(revision + '-tokenizer.json')
    }, { cacheName, revision })
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await alert(dialog, 'tokenizer.json: ファイルがありません')
    await assertCache(page)
  })

  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await alert(dialog, 'OPFS fixture error')
    await assertCache(page)
  }, { fixture: loadStall.replace('return new Promise(() => {});', "throw new DOMException('OPFS fixture error','NotReadableError');") })

  await withPage(browser, async ({ page, context }) => {
    await context.route('**/assets/engine-*.js', (route) => route.fulfill({ status: 404 }))
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await alert(dialog, '推論エンジンのインポート')
    await assertCache(page)
  })

  await withPage(browser, async ({ page, context }) => {
    const second = await context.newPage()
    await second.goto(base)
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await dialog.getByText('tokenizer.json', { exact: true }).waitFor()
    assert(await second.evaluate(async () => (await navigator.locks.query()).held.some(({ name }) => name === 'axforge-qwen35-4b')))
    await dialog.getByRole('button', { name: 'モデル読み込みを中断' }).click()
    await alert(dialog, 'モデル読み込みを中断')
    await load(dialog).waitFor()
    await second.waitForFunction(async () => !(await navigator.locks.query()).held.some(({ name }) => name === 'axforge-qwen35-4b'))
    await assertCache(page)
  }, { fixture: loadStall })

  await withPage(browser, async ({ page, context }) => {
    const second = await context.newPage()
    await second.goto(base)
    let finishImport
    const importBlocked = new Promise((release) => { finishImport = release })
    await context.route('**/assets/engine-*.js', async (route) => {
      await importBlocked
      await route.abort().catch(() => {})
    })
    try {
      const dialog = await openDiagnostics(page)
      await load(dialog).click()
      await dialog.getByText('推論エンジンのインポート', { exact: true }).first().waitFor()
      await second.waitForFunction(async () => {
        const { held } = await navigator.locks.query()
        return held.filter(({ name }) => name.startsWith('axforge-qwen35-4b')).length === 2
      })
      await dialog.getByRole('button', { name: 'モデル読み込みを中断' }).click()
      await second.waitForFunction(async () => {
        const { held } = await navigator.locks.query()
        return !held.some(({ name }) => name.startsWith('axforge-qwen35-4b'))
      })
      await assertCache(page)
    } finally {
      finishImport()
    }
  })

  await withPage(browser, async ({ page }) => {
    const dialog = await openDiagnostics(page)
    await alert(dialog, 'BuildMismatch')
    assert(await load(dialog).isDisabled())
  }, { fixture: "postMessage({type:'hello',build:'old-test-build'});" })

  let waitOnFirstWorker = true
  await withPage(browser, async ({ page }) => {
    await page.clock.install()
    const dialog = await openDiagnostics(page)
    await load(dialog).click()
    await dialog.getByText('tokenizer.json', { exact: true }).waitFor()
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(47_000)
    assert.equal(await dialog.getByRole('alert').count(), 0)
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.clock.runFor(47_000)
    await alert(dialog, 'TimeoutError')
    await load(dialog).click()
    await alert(dialog, 'fixture reached GPU after tokenizer')
    await assertCache(page)
  }, { intercept: () => {
    if (!waitOnFirstWorker) return ''
    waitOnFirstWorker = false
    return loadStall
  } })

  await withPage(browser, async ({ page }) => {
    let dialog = await openDiagnostics(page)
    await load(dialog).click()
    await dialog.getByText('tokenizer.json', { exact: true }).waitFor()
    await page.reload()
    dialog = await openDiagnostics(page)
    await dialog.getByText(/到達 OPFS ファイル検査/).waitFor()
    await assertCache(page)
  }, { fixture: loadStall })

  const onnxProgressFixture = `
    let loadingId;
    addEventListener('message', (event) => {
      const {data} = event;
      if (data.command?.action !== 'load') return;
      event.stopImmediatePropagation();
      loadingId = data.id;
      postMessage({type:'accepted',id:loadingId});
      postMessage({type:'status',phase:'loading'});
      postMessage({type:'runtime',runtime:{backend:'Asyncify'}});
      postMessage({type:'stage',id:loadingId,stage:'onnx',at:Date.now()});
      self.postWeightFixture(12);
    }, true);
    addEventListener('message', (event) => {
      if (event.data.fixtureBytes) self.postWeightFixture(event.data.fixtureBytes);
    });
    self.postWeightFixture = (cumulative) => postMessage({
      type:'weights',id:loadingId,progress:{
        method:'sync',total:20,cumulative,unique:8,ranges:2,unit:4,maxBuffer:4,path:'onnx/shard',at:Date.now(),
      },
    });
  `

  await withPage(browser, async ({ page }) => {
    await page.clock.install()
    await page.evaluate(() => {
      const NativeWorker = window.Worker
      window.Worker = class extends NativeWorker {
        constructor(...args) { super(...args); window.diagnosticWorkerForTest = this }
      }
    })
    let dialog = await openDiagnostics(page)
    await load(dialog).click()
    await dialog.getByText('12 B', { exact: true }).waitFor()
    await page.clock.runFor(31_000)
    await dialog.getByText(/前面で 30 秒以上/).waitFor()
    await dialog.getByRole('combobox', { name: /ONNX の進捗なし待機/ }).selectOption('30')
    await page.clock.runFor(15 * 60_000)
    assert.equal(await dialog.getByRole('alert').count(), 0)
    await page.evaluate(() => window.diagnosticWorkerForTest.postMessage({fixtureBytes:16}))
    await dialog.getByText('16 B', { exact: true }).waitFor()
    assert.equal(await dialog.getByText(/前面で 30 秒以上/).count(), 0)
    await page.clock.runFor(5_100)
    await page.reload()
    dialog = await openDiagnostics(page)
    await dialog.getByText(/完了記録なし（原因不明）/).waitFor()
    await dialog.getByText('16 B', { exact: true }).waitFor()
    await dialog.getByText('8 B', { exact: true }).waitFor()
    await dialog.getByText('4 B', { exact: true }).waitFor()
    await assertCache(page)
  }, { fixture: onnxProgressFixture })

  for (const test of [
    { key: 'rejected', code: "postMessage({type:'rejected',id:e.data.id,phase:'idle',reason:'fixture rejected'});", error: 'fixture rejected' },
    { key: 'crash', code: "throw new Error('fixture worker crash');", error: 'fixture worker crash' },
    { key: 'silent', code: "postMessage({type:'accepted',id:'stale-id'}); postMessage({type:'rejected',id:'stale-id',phase:'idle',reason:'must be ignored'});", error: 'TimeoutError' },
  ]) {
    await withPage(browser, async ({ page }) => {
      if (test.key === 'silent') await page.clock.install()
      const dialog = await openDiagnostics(page)
      await load(dialog).click()
      if (test.key === 'silent') await page.clock.runFor(12_000)
      await alert(dialog, test.error)
      await assertCache(page)
    }, { fixture: `addEventListener('message', e => {
      if(e.data.command?.action !== 'load') return;
      e.stopImmediatePropagation();
      ${test.code}
    });` })
  }

  await withPage(browser, async ({ page }) => {
    const text = page.getByRole('textbox', { name: 'メッセージ' })
    await text.focus()
    assert(await text.evaluate((element) => parseFloat(getComputedStyle(element).fontSize) >= 16))
    await page.evaluate(() => {
      Object.defineProperties(visualViewport, {
        height: { value: 400, configurable: true },
        offsetTop: { value: 20, configurable: true },
        scale: { value: 1, configurable: true },
      })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => document.querySelector('.app').getBoundingClientRect().height === 400)
    await page.evaluate(() => {
      Object.defineProperty(visualViewport, 'scale', { value: 1.5, configurable: true })
      visualViewport.dispatchEvent(new Event('resize'))
    })
    await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--viewport-height'))
    await text.blur()
    await page.evaluate(() => {
      Object.defineProperties(visualViewport, {
        height: { value: 844 }, offsetTop: { value: 0 }, scale: { value: 1 },
      })
      window.dispatchEvent(new Event('pageshow'))
    })
    await page.waitForFunction(() => document.querySelector('.app').getBoundingClientRect().height === 844)
  })
}

async function main() {
  const useWebKit = process.env.TEST_BROWSER === 'webkit'
  const softwareGpu = !useWebKit && process.env.TEST_SOFTWARE_WEBGPU
  const launchChromium = (args = []) => chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox', ...args],
  })
  const browser = await (useWebKit ? webkit.launch() : launchChromium())
  try {
    await run(browser)
    if (!softwareGpu) await automaticDiagnostics(browser)
  } finally {
    await browser.close()
  }
  if (softwareGpu) {
    const gpuBrowser = await launchChromium([
      '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface',
    ])
    try {
      await automaticDiagnostics(gpuBrowser)
      await smallSessionsThroughAxForge(gpuBrowser)
    } finally {
      await gpuBrowser.close()
    }
  }
  console.log(`${useWebKit ? 'WebKit' : 'Chromium'} inference initialization regression passed`)
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
