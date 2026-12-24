// Run against Pages-style preview with Chromium / software WebGPU.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { chromium } = require('playwright')
const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const key = 'axforge-three-stage-v1'
const revision = 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624'

async function main() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox','--enable-unsafe-webgpu','--use-angle=swiftshader','--enable-features=Vulkan','--disable-vulkan-surface'],
  })
  try {
    const context = await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true})
    const network = []
    await context.route('https://huggingface.co/**', route => { network.push(route.request().url()); return route.abort() })
    const page = await context.newPage()
    page.on('pageerror', error => console.error('pageerror', error))
    const journal = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key)
    async function open() {
      await page.goto(base)
      await page.getByRole('button', {name:'推論検証',exact:true}).click()
      await page.getByRole('button', {name:'1. 三段階推論実験',exact:true}).click({timeout:30000})
      return page.getByRole('region',{name:'三段階推論実験'})
    }
    let panel = await open()
    const budget = panel.getByRole('spinbutton', { name: /Sequential の管理対象メモリ予算/ })
    const reserve = panel.getByRole('spinbutton', { name: /Sequential の安全余裕/ })
    await budget.fill('17')
    await reserve.fill('2')
    await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
    await panel.getByRole('alert').filter({ hasText: /管理対象メモリが予算を超えます/ }).waitFor()
    const refused = await journal()
    assert.equal(refused.events.some(event => event.phase.endsWith('Worker 起動要求')), false)
    await budget.fill('32')
    await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
    await page.waitForFunction(({ key, id }) => {
      const value = JSON.parse(localStorage.getItem(key))
      return value?.id !== id && value?.outcome && value.outcome !== 'running'
    }, { key, id: refused.id }, { timeout: 120000 })
    let record = await journal()
    assert.equal(record.outcome,'success',JSON.stringify(record))
    assert.deepEqual(record.result,[8,11,14,17])
    const starts = record.events.filter(e=>e.phase.endsWith('Worker 起動要求'))
    const ends = record.events.filter(e=>e.phase.endsWith('Worker 終了要求完了'))
    assert.equal(starts.length,5)
    assert.equal(ends.length,5)
    for (let i=0;i<starts.length-1;i++) assert.ok(ends[i].at<=starts[i+1].at)
    const diagnostic = record.events.find(e => e.phase.endsWith('ランタイム診断計測'))
    assert.equal(diagnostic.values.smallProbeSessionCreates, 1)
    assert.equal(diagnostic.values.modelSessionCreates, 0)
    assert.equal(record.events.filter(e=>e.phase.endsWith('セッション解放完了')).length,4)
    assert.ok(await panel.getByRole('button',{name:'6. 実 4B 1 トークン'}).isDisabled())
    console.log('PASS: Sequential pre-allocation refusal with reserve, then successful execution within corrected budget')
    console.log('PASS: independent reference + three WebGPU sessions, ordered release, exact output and separate runtime diagnostic')
    if (await page.evaluate(() => typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function')) {
      await panel.getByRole('combobox').selectOption('JSPI')
      await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
      await page.waitForFunction(key => {const r=JSON.parse(localStorage.getItem(key));return r?.backend==='JSPI' && r.outcome!=='running'},key,{timeout:120000})
      const jspi=await journal()
      assert.equal(jspi.outcome,'success',JSON.stringify(jspi))
      assert.deepEqual(jspi.result,[8,11,14,17])
      console.log('PASS: JSPI WebGPU fixture route')
      const brokenWasm = '**/assets/ort-wasm-simd-threaded.jspi-*.wasm'
      await context.route(brokenWasm, route => route.fulfill({ status: 200, contentType: 'application/wasm', body: 'invalid fixture' }))
      await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
      await page.waitForFunction(({ key, id }) => {
        const value = JSON.parse(localStorage.getItem(key))
        return value?.id !== id && value?.outcome === 'failed'
      }, { key, id: jspi.id })
      const failed = await journal()
      assert.equal(failed.events.filter(event => event.phase.endsWith('Worker 起動要求')).length, 1)
      assert.equal(failed.events.filter(event => event.phase.endsWith('Worker 終了要求完了')).length, 1)
      assert.equal(failed.events.some(event => event.values?.backend === 'Asyncify'), false)
      await context.unroute(brokenWasm)
      await panel.getByRole('combobox').selectOption('Asyncify')
      await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
      try {
        await page.waitForFunction(({ key, id }) => {
          const value = JSON.parse(localStorage.getItem(key))
          return value?.id !== id && value?.backend === 'Asyncify' && typeof value.finished === 'number'
        }, { key, id: failed.id }, { polling: 100, timeout: 120_000 })
      } catch (cause) {
        const latest = await journal()
        throw new Error(JSON.stringify({ backend: latest?.backend, outcome: latest?.outcome,
          events: latest?.events?.slice(-5) }), { cause })
      }
      const recovered = await journal()
      assert.equal(recovered.outcome, 'success', JSON.stringify(recovered.events.slice(-8)))
      assert.deepEqual(recovered.result, [8, 11, 14, 17])
      console.log('PASS: failed JSPI Worker terminated before switching to an independent Asyncify Worker')
    }
    const workerPath = '**/assets/stage.worker-*.js'
    const beforeMismatch = await journal()
    const artifact = await (await context.request.get(new URL('axforge-build.json', base).href)).json()
    await context.route(workerPath, route => route.fulfill({ contentType: 'text/javascript', body:
      `self.postMessage({identity: ${JSON.stringify({ ...artifact, build: 'stale-worker' })}});
      self.onmessage = () => { throw Error('job dispatched to a stale Worker') };`
    }))
    await panel.getByRole('button', { name: '4. 小型三分割テスト' }).click()
    await panel.getByRole('alert').filter({ hasText: /識別情報が不一致.*build/ }).waitFor()
    const mismatched = await journal()
    assert.notEqual(mismatched.id, beforeMismatch.id)
    assert.equal(mismatched.outcome, 'failed')
    assert.equal(mismatched.events.filter(event => event.phase.endsWith('Worker 終了要求完了')).length, 1)
    await context.unroute(workerPath)
    console.log('PASS: mismatched Worker build was terminated before its job')
    // Termination on user cancellation, and no automatic launch of next stage.
    await context.route('**/assets/stage.worker-*.js', route=>route.fulfill({status:200,contentType:'text/javascript',body:'self.onmessage=()=>{}'}))
    await panel.getByRole('button',{name:'4. 小型三分割テスト'}).click()
    await page.waitForFunction(key=>{const r=JSON.parse(localStorage.getItem(key));return r?.outcome==='running' && r.events.length>0},key)
    await panel.getByRole('button',{name:'三段階推論を中断'}).click()
    await page.waitForFunction(key=>JSON.parse(localStorage.getItem(key))?.outcome==='cancelled',key)
    const cancelled=await journal()
    assert.equal(cancelled.events.filter(e=>e.phase.endsWith('Worker 起動要求')).length,1)
    assert.equal(cancelled.events.filter(e=>e.phase.endsWith('Worker 終了要求完了')).length,1)
    assert.ok(await page.evaluate(()=>navigator.locks.request('axforge-auto-diagnostics-v1',{ifAvailable:true},l=>!!l)))
    await context.unroute('**/assets/stage.worker-*.js')
    console.log('PASS: explicit cancellation stops queue and releases diagnostic lock')
    if (process.env.QWEN_GRAPH && process.env.QWEN_EMBED) {
      // The real graph bytes but no real weights: reconstruction should succeed,
      // the cache weight gate must reject safely, and no network download occurs.
      const assets = {
        'onnx/decoder_model_merged_q4f16.onnx': fs.readFileSync(process.env.QWEN_GRAPH).toString('base64'),
        'onnx/embed_tokens_q4f16.onnx': fs.readFileSync(process.env.QWEN_EMBED).toString('base64'),
      }
      await page.evaluate(async ({assets,revision})=>{
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('axforge-qwen35-4b-onnx-v1',{create:true})
        const files = {}
        async function write(name,data) {
          const h = await dir.getFileHandle(name,{create:true}); const w=await h.createWritable()
          await w.write(data);await w.close()
        }
        for(const [path,s] of Object.entries(assets)){
          const data=Uint8Array.from(atob(s),c=>c.charCodeAt(0));files[path]=data.length
          await write(revision+'-'+path.replace('/','~'),data)
        }
        await write('manifest.json',JSON.stringify({revision,files}))
      }, {assets,revision})
      await panel.getByRole('button',{name:'5. 既存キャッシュ・3 グラフ検証'}).click()
      await page.waitForFunction(key=>{
        const r=JSON.parse(localStorage.getItem(key));return r?.check==='verify' && r.outcome!=='running'
      },key,{timeout:120000})
      record=await journal()
      assert.equal(record.outcome,'failed')
      assert.match(record.error,/既存外部重みが不足/)
      assert.equal(record.events.filter(e=>e.phase.endsWith('分割グラフ検証済み')).length,3)
      assert.ok(await panel.getByRole('button',{name:'6. 実 4B 1 トークン'}).isDisabled())
      console.log('PASS: actual Qwen graph reconstruction hashes match all 3; missing weights rejected')
      panel=await open()
      await panel.getByText('前回の記録:',{exact:false}).click()
      assert.ok(await panel.getByText('既存外部重みが不足',{exact:false}).count())
      console.log('PASS: diagnostic restored after reload')
    }
    assert.deepEqual(network,[])
    await context.close()
  } finally { await browser.close() }
}
main().catch(error=>{console.error(error);process.exitCode=1})
