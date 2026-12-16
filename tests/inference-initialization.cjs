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
Object.defineProperty(navigator, 'gpu', { value: { requestAdapter: async () => ({
  features: new Set(['shader-f16']),
  limits: { maxBufferSize: 2**30, maxStorageBufferBindingSize: 2**30, maxStorageBuffersPerShaderStage: 44 },
  requestDevice: async () => { throw Error('fixture reached GPU after tokenizer'); }
}) } });
`

const workerPattern = '**/assets/inference.worker-*.js'
const autoWorkerPattern = '**/assets/autoDiagnostic.worker-*.js'
const autoJournalKey = 'axforge-auto-diagnostics-v1'

async function withPage(browser, task, { fixture = '', seed = true, intercept, autoFixture } = {}) {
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
        await route.fulfill({ response, body: autoFixture + '\n' + await response.text() })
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
          await writer.write(text)
          await writer.close()
        }
        const files = {}
        for (const [path, text] of Object.entries(assets)) {
          files[path] = new TextEncoder().encode(text).length
          await write(revision + '-' + path.replace('/', '~'), text)
        }
        await write('manifest.json', JSON.stringify({ revision, files }))
      }, { assets, cacheName, revision })
    }
    await task({ page, context })
    assert.deepEqual(requests, [])
  } finally {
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
    await panel.getByText('低負荷検査の記録 8 / 8', { exact: true }).waitFor({ timeout: 60_000 })
    const before = await journal(page)
    assert.deepEqual(before.entries.map(({ check }) => check),
      ['webgpu', 'wasm', 'jspi', 'asyncify', 'opfs', 'config', 'tokenizer', 'onnx'])
    for (const check of ['wasm', 'asyncify', 'opfs', 'config', 'tokenizer']) {
      const entry = before.entries.find((item) => item.check === check)
      assert.equal(entry.outcome, 'success', JSON.stringify(entry))
      assert(entry.samples.length >= 2)
    }
    if (process.env.TEST_SOFTWARE_WEBGPU) {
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
    assert.equal((await journal(other)).entries.length, 9)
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
    await restored.getByText('低負荷検査の記録 2 / 8', { exact: true }).waitFor()
    assert.equal((await journal(page)).entries.length, 2)
    await restored.getByRole('button', { name: '未実行の低負荷検査を再開' }).click()
    await restored.getByText('低負荷検査の記録 8 / 8', { exact: true }).waitFor()
    const entries = (await journal(page)).entries
    assert.deepEqual(entries.map(({ outcome }) => outcome), [
      'timeout', 'interrupted', 'unmeasurable', 'failed', 'success', 'success', 'success', 'success',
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
  const browser = await (useWebKit ? webkit.launch() : chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ['--no-sandbox', ...(process.env.TEST_SOFTWARE_WEBGPU ? [
      '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface',
    ] : [])],
  }))
  try {
    await run(browser)
    await automaticDiagnostics(browser)
    console.log(`${useWebKit ? 'WebKit' : 'Chromium'} inference initialization regression passed`)
  } finally {
    await browser.close()
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
