// Build with VITE_IFRAME_PARENT_ORIGINS=http://127.0.0.1:4173 and --base=/AxForge/.
// Run with a preview at http://127.0.0.1:4173/AxForge/ and Playwright/Chromium installed.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { resolve, extname, sep } = require('node:path')
const { chromium } = require('playwright')

const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const stagePath = process.env.TEST_STAGE_PATH || new URL(base).pathname
const parentOrigin = new URL(base).origin
const dist = resolve(process.env.TEST_STAGE_DIST || resolve(__dirname, '../dist'))
const contentTypes = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm' }

async function stageServer(host, crossSite) {
  const fetchSites = new Set()
  const { stageHeaders } = await import('../tools/iframe/package-stage.mjs')
  const stagePolicy = stageHeaders('https://example.com')
  const headers = crossSite ? { ...stagePolicy,
    'Content-Security-Policy': stagePolicy['Content-Security-Policy'].replace('https://example.com', parentOrigin) } : {}

  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    if (path.endsWith('/iframe-stage.html')) fetchSites.add(request.headers['sec-fetch-site'])
    const file = resolve(dist, path.slice(stagePath.length))
    if (path === '/blank') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
    if (path === '/stale-heartbeat' || path === '/busy-heartbeat' || path === '/stale-build') {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><script>
        window.addEventListener('message', ({ source, origin, data, ports }) => {
          if (source !== parent || origin !== ${JSON.stringify(parentOrigin)} || data.kind !== 'connect') return
          const port = ports[0]
          const identity = location.pathname === '/stale-build' ? { ...data.identity, build: 'old-stage-build' } : data.identity
          port.postMessage({ ...data, kind: 'connected', identity })
          port.onmessage = ({ data }) => {
            if (data.kind === 'init') port.postMessage({ ...data, kind: 'ready' })
            if (data.kind === 'ping') {
              window.pings = (window.pings || 0) + 1
              if (location.pathname === '/stale-heartbeat') port.postMessage({ ...data, kind: 'pong', runId: 99 })
              else window.replyToPing = () => port.postMessage({ ...data, kind: 'pong' })
            }
            if (data.kind === 'real') {
              const reply = () => port.postMessage({ ...data, kind: 'real-result', environment: {}, crossOriginBlob: true })
              if (data.action === 'probe' && data.stage === 1) window.finishProbe = reply
              else reply()
            }
            if (data.kind === 'release') port.close()
          }
        })
      </script>`)
    }
    try {
      if (!path.startsWith(stagePath) || !file.startsWith(dist + sep)) return response.writeHead(404).end()
      const bytes = await readFile(file)
      response.writeHead(200, { ...headers, 'content-type': contentTypes[extname(file)] || 'application/octet-stream' }).end(bytes)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((resolve, reject) => server.listen(0, host === 'localhost' ? '127.0.0.1' : host === '[::1]' ? '::1' : host, resolve).once('error', reject))
  return { server, fetchSites, origin: 'http://' + host + ':' + server.address().port }
}

async function open(page) {
  await page.goto(base)
  await page.getByRole('button', { name: '推論検証', exact: true }).click()
  await page.getByRole('button', { name: '1. 三段階推論実験', exact: true }).click()
  return page.getByRole('region', { name: '三段階推論実験', exact: true })
}

async function checkProtocol(context, origin, wrongOrigin) {
  const createFrame = async (page, src) => {
    const handle = await page.evaluateHandle(src => {
      const frame = document.createElement('iframe')
      frame.src = src
      const loaded = new Promise(resolve => { frame.onload = () => resolve(frame) })
      document.body.append(frame)
      return Promise.race([loaded, new Promise((_, reject) => setTimeout(() => reject(new Error("iframe load timeout: " + src)), 8000))])
    }, src)
    return handle.asElement()
  }
  const endpoint = origin + stagePath + 'iframe-stage.html?stage=1'
  const page = await context.newPage()
  try {
    // An actual MessageEvent from a disallowed parent origin.
    await page.goto(wrongOrigin + '/blank')
    await createFrame(page, endpoint)
    const wrong = await page.evaluate(async origin => {
      const channel = new MessageChannel()
      const heard = new Promise(resolve => {
        channel.port1.onmessage = () => resolve(true)
        setTimeout(() => resolve(false), 150)
      })
      frames[0].postMessage({ version: 3, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
      const result = await heard
      channel.port1.close()
      return result
    }, origin)
    assert.equal(wrong, false)

    const allowedParent = new URL('iframe-stage.html', base).href
    await page.goto(allowedParent)
    await createFrame(page, endpoint)
    const sibling = await createFrame(page, allowedParent)
    const siblingFrame = await sibling.contentFrame()
    const wrongSource = await siblingFrame.evaluate(async origin => {
      const channel = new MessageChannel()
      const heard = new Promise(resolve => {
        channel.port1.onmessage = () => resolve(true)
        setTimeout(() => resolve(false), 150)
      })
      parent.frames[0].postMessage({ version: 3, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
      const result = await heard
      channel.port1.close()
      return result
    }, origin)
    assert.equal(wrongSource, false)

    const oldVersion = await page.evaluate(async origin => {
      const channel = new MessageChannel()
      const heard = new Promise(resolve => {
        channel.port1.onmessage = () => resolve(true)
        setTimeout(() => resolve(false), 150)
      })
      frames[0].postMessage({ version: 2, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
      const result = await heard
      channel.port1.close()
      return result
    }, origin)
    assert.equal(oldVersion, false)

    const identity = JSON.parse(await readFile(resolve(dist, 'axforge-build.json'), 'utf8'))
    for (const key of ['build', 'revision', 'graphs', 'routes']) {
      const result = await page.evaluate(async ({ origin, identity, key }) => {
        const channel = new MessageChannel()
        const reply = new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('missing mismatched identity response')), 3000)
          channel.port1.onmessage = ({ data }) => { clearTimeout(timeout); resolve(data) }
        })
        frames[0].postMessage({ version: 3, stage: 1, kind: 'connect', requestId: 1, runId: 0,
          identity: { ...identity, [key]: 'stale' } }, origin, [channel.port2])
        try { return await reply } finally { channel.port1.close() }
      }, { origin, identity, key })
      assert.equal(result.kind, 'error')
      assert.ok(result.error.includes('(' + key + ')'))
    }

    const result = await page.evaluate(async ({ origin, identity }) => {
      const channel = new MessageChannel()
      const messages = []
      let receive
      channel.port1.onmessage = ({ data }) => {
        if (data.kind === 'stage-event') return
        messages.push([data.kind, data.requestId, data.runId])
        receive?.()
      }
      const send = (kind, requestId, runId = 0, fields = {}, transfer = []) => {
        channel.port1.postMessage({ version: 3, stage: 1, kind, requestId, runId, ...fields }, transfer)
      }
      async function waitFor(count) {
        if (messages.length >= count) return
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Protocol replies: ' + JSON.stringify(messages))), 15_000)
          receive = () => {
            if (messages.length < count) return
            clearTimeout(timeout)
            resolve()
          }
        })
      }
      frames[0].postMessage({ version: 3, stage: 1, kind: 'connect', requestId: 1, runId: 0, identity }, origin, [channel.port2])
      await waitFor(1)
      send('init', 2)
      await waitFor(2)
      send('run', 3, 1, { packets: { x: 'invalid' } })
      await waitFor(3)
      send('ping', 4, 0, { version: 99 })
      send('ping', 4, 0, { stage: 2 })
      send('run', 3, 2) // Replayed request ID.
      send('run', 4, 1) // Repeated run ID.
      const x = new Float32Array([0, 1, 2, 3]).buffer
      const state = new Float32Array([1, 1, 1, 1]).buffer
      send('run', 5, 2, { packets: { x: { type: 'float32', dims: [4], buffer: x },
        state: { type: 'float32', dims: [4], buffer: state } } }, [x, state])
      await waitFor(4)
      send('release', 6)
      send('ping', 7)
      await new Promise(resolve => setTimeout(resolve, 150))
      channel.port1.close()
      return { messages, detached: x.byteLength === 0 && state.byteLength === 0 }
    }, { origin, identity: JSON.parse(await readFile(resolve(dist, 'axforge-build.json'), 'utf8')) })
    assert.deepEqual(result, {
      messages: [['connected', 1, 0], ['ready', 2, 0], ['error', 3, 1], ['result', 5, 2]],
      detached: true,
    })
    console.log('PASS: origin, source, envelope, replay, tensor validation, buffer detach and port release')
  } finally {
    await page.close()
  }
}

async function main() {
  const stages = []
  let browser
  try {
    const crossSite = process.env.TEST_CROSS_SITE === '1'
    const fourSites = process.env.TEST_FOUR_SITES === '1'
    const hosts = crossSite ? ['localhost', '[::1]', 'localhost'] : ['127.0.0.1', '127.0.0.1', '127.0.0.1']
    for (const host of hosts) stages.push(await stageServer(host, crossSite))
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'],
    })
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
    if (fourSites) {
      const { stageHeaders } = await import('../tools/iframe/package-stage.mjs')
      const headers = stageHeaders('https://example.com')
      headers['Content-Security-Policy'] = headers['Content-Security-Policy'].replace('https://example.com', parentOrigin)
      for (const [i, stage] of stages.entries()) {
        // Serve the production child bundle on three distinct registrable sites inside Chromium.
        stage.origin = 'https://axforge-fixture-' + (i + 1) + '.github.io'
        await context.route(stage.origin + '/**', async route => {
          const path = new URL(route.request().url()).pathname
          const file = resolve(dist, path.slice(stagePath.length))
          if (!path.startsWith(stagePath) || !file.startsWith(dist + sep)) return route.fulfill({ status: 404 })
          try {
            await route.fulfill({ body: await readFile(file), headers, contentType: contentTypes[extname(file)] || 'application/octet-stream' })
          } catch { await route.fulfill({ status: 404 }) }
        })
      }
    }
    // The exact-origin policy test needs to load the child under a disallowed parent,
    // so run it separately from the configuration that blocks embedding at the HTTP layer.
    if (!crossSite && !fourSites) await checkProtocol(context, stages[0].origin, stages[1].origin)
    const page = await context.newPage()
    const panel = await open(page)
    const workerButton = panel.getByRole('button', { name: '4. 小型三分割テスト' })
    assert.equal(await workerButton.isEnabled(), true)
    await panel.getByRole('button', { name: '8. Cross-Site Iframe Backend を選択' }).click()
    assert.equal(await workerButton.isDisabled(), true)
    const iframePanel = panel.getByRole('region', { name: '別サイト iframe 診断' })
    const connect = iframePanel.getByRole('button', { name: /^9\./ })
    const run = iframePanel.getByRole('button', { name: /^10\./ })
    const stop = iframePanel.getByRole('button', { name: /^11\./ })
    const frames = page.locator('iframe[title^="AxForge Stage"]')
    const input = stage => iframePanel.getByRole('textbox', { name: 'Stage ' + stage + ' URL' })
    for (const [index, { origin }] of stages.entries()) await input(index + 1).fill(origin + stagePath + 'iframe-stage.html')
    if (process.env.TEST_RETENTION === '1') {
      const profile = iframePanel.getByRole('combobox', { name: '実験用のリソース再利用' })
      const supply = iframePanel.getByRole('button', { name: /^14\./ })
      const steps = iframePanel.getByRole('combobox', { name: '小型試験のステップ数' })
      const staged = iframePanel.getByRole('status').filter({ hasText: /重み供給・分散初期化合格.*8, 11, 14, 17/ })
      async function waitForTrial() {
        const error = iframePanel.getByRole('alert').first()
        try {
          await staged.or(error).first().waitFor({ timeout: 120_000 })
        } catch (cause) {
          throw new Error(await iframePanel.getByRole('status').allTextContents(), { cause })
        }
        if (await error.isVisible()) throw new Error(await error.innerText())
        await staged.waitFor()
      }
      const config = []
      let previousCopy
      async function readDiagnostics() {
        await iframePanel.getByRole('button', { name: /^12\./ }).click()
        await page.waitForFunction(async previous => {
          const value = await navigator.clipboard.readText()
          return value && value !== previous
        }, previousCopy)
        previousCopy = await page.evaluate(() => navigator.clipboard.readText())
        return JSON.parse(previousCopy)
      }
      for (const three of [false, true]) {
        await input(3).fill(three ? stages[2].origin + stagePath + 'iframe-stage.html' : '')
        await connect.click()
        await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
        assert.equal(new URL(await page.locator('iframe[title="AxForge Stage 3"]').getAttribute('src')).origin,
          stages[three ? 2 : 0].origin)
        await iframePanel.getByRole('button', { name: /^9a\./ }).click()
        await iframePanel.getByText('実行環境確認完了', { exact: true }).waitFor({ timeout: 90_000 })
        await iframePanel.getByRole('combobox', { name: /外部重みの供給経路/ }).selectOption(fourSites ? 'A' : 'B')
        if (!fourSites) await iframePanel.getByRole('combobox', { name: 'iframe の WASM ランタイム' }).selectOption('Asyncify')
        for (const retain of [false, true]) {
          await profile.selectOption(retain ? 'Retained Stages' : 'Ultra Low Memory')
          await steps.selectOption('2')
          await iframePanel.getByRole('spinbutton', { name: /メモリ予算/ }).fill('320')
          await supply.click()
          await waitForTrial()
          const events = (await readDiagnostics()).checkpoint.fixtureObservations
          const tokens = events.filter(entry => entry.phase === '小型トークン照合完了').slice(-2)
          assert.equal(tokens.length, 2)
          const output = tokens.map(entry => entry.values.output)
          const state = tokens.map(entry => entry.values.state)
          const from = events.findLastIndex(entry => entry.phase === 'iframe 実行経路')
          const trial = events.slice(from)
          const stage1 = phase => trial.filter(entry => entry.phase === 'iframe Stage 1 · ' + phase && entry.values.stage === 1)
          assert.equal(stage1('セッション作成完了').length, retain ? 1 : 2)
          assert.equal(stage1('セッション解放完了').length, retain ? 1 : 2)
          assert.equal(stage1('Worker 生成').length, retain ? 1 : 2)
          assert.equal(stage1('Worker 終了要求完了').length, retain ? 1 : 2)
          const observed = trial.filter(entry => /(?:WebGPU ステージ計測|常駐ステージ計測)$/.test(entry.phase))
          const observation = { mode: three ? retain ? 'D' : 'B' : retain ? 'C' : 'A', output, state,
            sessions: trial.filter(entry => entry.phase.endsWith('セッション作成完了')).length,
            loads: trial.filter(entry => entry.phase.endsWith('外部重み参照準備完了')).length,
            workers: trial.filter(entry => entry.phase.endsWith('Worker 生成')).length,
            terminated: trial.filter(entry => entry.phase.endsWith('Worker 終了要求完了')).length,
            cpuCopied: trial.filter(entry => entry.phase.endsWith('CPU 出力回収完了')).reduce((bytes, entry) => bytes + entry.values.copiedBytes, 0),
            wasm: trial.filter(entry => entry.phase.endsWith('ORT 使用終了')).map(entry => entry.values.observedWasmBytes),
            stages: observed.map(entry => ({ stage: entry.values.stage, gpu: entry.values.bufferBytesCreated,
              bindGroups: entry.values.bindGroupsCreated, inferenceMilliseconds: entry.values.inferenceMilliseconds })) }
          config.push(observation)
          console.log('Retention:', JSON.stringify(observation))
        }
        if (three) {
          await iframePanel.getByRole('spinbutton', { name: /メモリ予算/ }).fill('288')
          await supply.click()
          await waitForTrial()
          const events = (await readDiagnostics()).checkpoint.fixtureObservations
          assert.equal(events.findLast(entry => entry.phase === '小型常駐予算評価').values.reservedBytes, 0)
          console.log('PASS: the combined-budget check fell back to sequential release')
          await iframePanel.getByRole('spinbutton', { name: /メモリ予算/ }).fill('320')
          let reached
          let resume
          const started = new Promise(resolve => { reached = resolve })
          const holdWorker = new Promise(resolve => { resume = resolve })
          const pattern = stages[1].origin + stagePath + 'assets/stage.worker-*.js'
          await context.route(pattern, async route => { reached(); await holdWorker; await route.abort().catch(() => {}) })
          try {
            await supply.click()
            await Promise.race([started, page.waitForTimeout(60_000).then(() => { throw Error('Stage 2 Worker が起動しませんでした。') })])
            await stop.click()
            await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
            const stoppedLog = (await readDiagnostics()).log
            assert(stoppedLog.some(entry => entry.phase === 'ステージ停止・解放要求の応答確認' &&
              entry.values.stage === 1 && entry.values.retainedWorkerPresent === true))
            assert.equal(await frames.count(), 0)
            console.log('PASS: stop acknowledges a retained Worker and releases all frames')
          } finally {
            resume()
            await context.unroute(pattern)
          }
        }
        if (await frames.count()) await stop.click()
        await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
        assert.equal(await frames.count(), 0)
      }
      for (const entry of config) {
        assert.deepEqual(entry.output, config[0].output)
        assert.deepEqual(entry.state, config[0].state)
      }
      console.log('PASS: two-step output and state match across A/B/C/D')
      return
    }
    if (!crossSite) {
      await input(3).fill('')
      await connect.click()
      await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
      const third = page.locator('iframe[title="AxForge Stage 3"]')
      assert.equal(new URL(await third.getAttribute('src')).origin, stages[0].origin)
      await stop.click()
      await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
      await input(3).fill(stages[2].origin + '/stale-build')
      await connect.click()
      await iframePanel.getByRole('alert').filter({ hasText: /不一致です \(build\)/ }).first().waitFor()
      assert.equal(await frames.count(), 0)
      await input(3).fill(stages[2].origin + stagePath + 'iframe-stage.html')
    }
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    assert.equal(await frames.count(), 3)
    for (const { origin } of stages) await iframePanel.getByText(origin).filter({ hasText: '待機中' }).waitFor()
    for (let i = 0; i < 2; i++) {
      await run.click()
      await iframePanel.getByText('小型比較合格 · 出力 8, 11, 14, 17', { exact: true }).waitFor({ timeout: 45_000 })
    }
    await iframePanel.getByRole('button', { name: /^12\./ }).click()
    await iframePanel.getByText('iframe 診断ログをコピーしました。').waitFor()
    const log = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
    const connectionSteps = [
      'iframe 読み込み開始', 'iframe 読み込み完了', 'MessageChannel 接続開始', 'MessageChannel 接続完了',
      'init 送信開始', 'init 受信完了', '内部初期化開始', '内部初期化完了', 'ready 送信開始', 'ready 受信完了',
    ]
    const connectionLog = log.log.filter(entry => connectionSteps.some(step => entry.phase.endsWith(' · ' + step))).slice(-3 * connectionSteps.length)
    assert.deepEqual(connectionLog.map(entry => entry.phase),
      [1, 2, 3].flatMap(stage => connectionSteps.map(step => 'Stage ' + stage + ' · ' + step)))
    for (const entry of connectionLog) assert.ok(entry.values.milliseconds >= 0)
    console.log('PASS: each iframe mounts after the preceding ready, with all initialization milestones recorded')
    for (const runId of [1, 2]) {
      const events = log.log.filter(entry => entry.values?.runId === runId)
      assert.deepEqual(events.map(entry => entry.phase), ['iframe Stage 1', 'iframe Stage 2', 'iframe Stage 3'])
      assert.deepEqual(events.map(entry => entry.values.transferBytes), [32, 0, 32])
    }
    await iframePanel.getByText(/Stage 1 · 待機中.*ハートビート/).waitFor()
    await stop.click()
    await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
    assert.equal(await frames.count(), 0)
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    await run.click()
    await iframePanel.getByText('小型比較合格 · 出力 8, 11, 14, 17', { exact: true }).waitFor()
    await frames.first().evaluate((frame, url) => { frame.src = url }, stages[0].origin + '/blank')
    await iframePanel.getByRole('status').filter({ hasText: /^異常終了・解放済み/ }).waitFor()
    assert.equal(await frames.count(), 0)
    console.log('PASS: four local origins, ordered fixture, two repeat runs, heartbeat, stop/reconnect and navigation failure')

    const initRoute = stages[1].origin + stagePath + 'assets/realStage-*.js'
    let failImport
    const holdImport = new Promise(resolve => { failImport = resolve })
    await context.route(initRoute, async route => {
      await holdImport
      await route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("test init module failure")' })
    })
    try {
      await connect.click()
      await iframePanel.getByRole('status').filter({ hasText: 'Stage 2 · 内部初期化開始' }).waitFor()
      await iframePanel.getByRole('timer').filter({ hasText: /経過時間 [1-9]/ }).waitFor()
      assert.equal(await frames.count(), 2)
      failImport()
      await iframePanel.getByRole('alert').filter({ hasText: 'test init module failure' }).first().waitFor()
      assert.equal(await frames.count(), 0)
      console.log('PASS: Stage 2 wait and elapsed time are visible; init exception releases stages without mounting Stage 3')
    } finally {
      failImport()
      await context.unroute(initRoute)
    }

    const workerRoute = stages[0].origin + stagePath + 'assets/stage.worker-*.js'
    await context.route(workerRoute, route => route.fulfill({
      contentType: 'text/javascript', body: 'throw new Error("test stage Worker failure")',
    }))
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    await run.click()
    await iframePanel.getByRole('alert').filter({ hasText: 'test stage Worker failure' }).first().waitFor()
    assert.equal(await frames.count(), 0)
    await context.unroute(workerRoute)
    console.log('PASS: a Worker startup exception reaches the parent and tears down all stages')

    await context.route(workerRoute, route => route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {}' }))
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    await run.click()
    await iframePanel.getByText(/Stage 1 · 実行中/).waitFor()
    await stop.click()
    await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
    assert.equal(await frames.count(), 0)
    assert.equal(await page.evaluate(() => navigator.locks.request('axforge-auto-diagnostics-v1', { ifAvailable: true }, lock => !!lock)), true)
    await context.unroute(workerRoute)
    console.log('PASS: stop during a pending stage rejects the run and releases the diagnostic lock')

    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    const environment = iframePanel.getByRole('button', { name: /^9a\./ })
    await environment.click()
    const ready = iframePanel.getByText('実行環境確認完了', { exact: true })
    if (crossSite) {
      assert.ok(stages.every(stage => stage.fetchSites.has('cross-site')))
      console.log('PASS: browser classified iframe requests as cross-site and stage CSP allowed the trusted parent')
    }
    await ready.waitFor({ timeout: 45_000 })
    const budget = iframePanel.getByRole('spinbutton', { name: /メモリ予算/ })
    // Keep the default 256 MiB reserve in the small-budget scenarios.
    const setAvailableBudget = availableMiB => budget.fill(String(256 + availableMiB))
    const route = iframePanel.getByRole('combobox', { name: /外部重みの供給経路/ })
    await route.selectOption('B')
    const supply = iframePanel.getByRole('button', { name: /^14\./ })
    const ranStaged = () => iframePanel.getByRole('status').filter({ hasText: /重み供給・分散初期化合格.*8, 11, 14, 17/ }).waitFor({ timeout: 45_000 })
    if (crossSite) {
      await iframePanel.getByText(/Worker 利用可能.*OPFS 利用不可/).first().waitFor()
      await setAvailableBudget(32)
      assert.equal(await supply.isDisabled(), true)
      await route.selectOption('A')
      const fixture = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory()
        const dir = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1', { create: true })
        const file = await dir.getFileHandle('retained-fixture', { create: true })
        const writer = await file.createWritable()
        await writer.write('preserve')
        await writer.close()
        window.blobFault = ''
        const send = MessagePort.prototype.postMessage
        MessagePort.prototype.postMessage = function (data, ...args) {
          if (data?.action === 'infer' && window.blobFault === 'governor') {
            delete data.governor
            window.blobFault = ''
          }
          if (data?.blobWeights && window.blobFault !== 'governor' && window.blobFault) {
            if (window.blobFault === 'revision') data.blobWeights.revision = '0'.repeat(40)
            if (window.blobFault === 'range') data.blobWeights.ranges[0].offset++
            if (window.blobFault === 'file') data.blobWeights.files[0].size++
            window.blobFault = ''
          }
          return send.call(this, data, ...args)
        }
        return (await file.getFile()).name
      })
      for (const [fault, expected] of [['revision', /リビジョン/], ['range', /範囲が一致しません/], ['file', /ファイル名または容量/], ['governor', /メモリ予算の形式/]]) {
        await page.evaluate(value => { window.blobFault = value }, fault)
        await supply.click()
        await iframePanel.getByRole('alert').filter({ hasText: expected }).waitFor()
      }
      for (const frame of page.frames().slice(1)) await frame.evaluate(() => {
        const send = MessagePort.prototype.postMessage
        MessagePort.prototype.postMessage = function (data, ...args) {
          if (data?.kind !== 'real-result' || data.route !== 'A') return send.call(this, data, ...args)
          send.call(this, { ...data, runId: data.runId - 1, bytes: -1 })
          send.call(this, data, ...args)
          send.call(this, { ...data, bytes: -1 })
        }
      })
      await supply.click()
      await ranStaged()
      await iframePanel.getByRole('button', { name: /^12\./ }).click()
      const exported = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
      const log = exported.log.slice(exported.log.findLastIndex(entry => entry.phase === 'iframe 実行経路'))
      const reads = log.filter(entry => entry.phase.endsWith('ORT Blob.slice 範囲要求'))
      assert.deepEqual([...new Set(reads.map(entry => entry.values.stage))], [1, 2, 3])
      assert.ok(reads.every(entry => entry.values.length > 0 && entry.values.length < Buffer.from(require('../src/inference/threeStage/fixture.json').weights, 'base64').length))
      for (const stage of [1, 2, 3]) {
        const streamed = log.filter(entry => entry.phase.endsWith('ORT Blob ストリーム読込実績') && entry.values.stage === stage)
        const requested = reads.filter(entry => entry.values.stage === stage).reduce((sum, entry) => sum + entry.values.length, 0)
        assert.equal(streamed.at(-1)?.values.readBytes, requested)
        assert.ok(streamed.at(-1).values.maxBuffer > 0 && streamed.at(-1).values.maxBuffer <= 1024 * 1024)
      }
      assert.equal(log.filter(entry => entry.phase === '親 OPFS File の構造化クローン受信確認' && entry.values.readBytes === 0).length, 3)
      assert.equal(log.filter(entry => entry.phase === 'Blob 供給参照の解放要求完了').length, 3)
      assert.equal(log.some(entry => entry.phase.endsWith('一時 OPFS と Writer を解放')), false)
      assert.equal(await page.evaluate(async name => {
        const root = await navigator.storage.getDirectory()
        const dir = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1')
        for await (const key of root.keys()) if (key.startsWith('axforge-blob-fixture-')) return 'leftover'
        return (await (await dir.getFileHandle(name)).getFile()).text()
      }, fixture), 'preserve')
      let workerRequested
      const pendingWorker = new Promise(resolve => { workerRequested = resolve })
      await context.route(workerRoute, async route => {
        await route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {}' })
        workerRequested()
      })
      await supply.click()
      await Promise.race([pendingWorker, new Promise((_, reject) => setTimeout(() => reject(new Error('direct Worker did not start')), 20_000).unref())])
      const savedBeforeStop = await page.evaluate(() => JSON.parse(localStorage.getItem('axforge-cross-site-diagnostics-v3')))
      assert.equal(savedBeforeStop.outcome, 'running')
      assert.ok(savedBeforeStop.checkpoints.some(entry => entry.phase === 'セッション・GPU・推論・解放 開始'))
      await stop.click()
      await iframePanel.getByRole('status').filter({ hasText: '停止・解放済み' }).waitFor()
      await page.waitForFunction(async () => {
        const root = await navigator.storage.getDirectory()
        for await (const key of root.keys()) if (key.startsWith('axforge-blob-fixture-')) return false
        return navigator.locks.request('axforge-auto-diagnostics-v1', { ifAvailable: true }, lock => !!lock)
      })
      // Playwright receives out-of-process frame detach events asynchronously.
      assert.equal(await frames.count(), 0)
      await Promise.all(page.frames().slice(1).map(frame =>
        page.waitForEvent('framedetached', { predicate: detached => detached === frame })))
      assert.equal(page.frames().length, 1)
      await page.evaluate(() => {
        const setItem = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key === 'axforge-cross-site-diagnostics-v3') throw new DOMException('fixture', 'QuotaExceededError')
          return setItem.call(this, key, value)
        }
      })
      await iframePanel.getByRole('button', { name: '実機検証の事前準備をまとめて実行' }).click()
      await iframePanel.getByRole('alert').filter({ hasText: '工程開始前の診断ログを保存できません' }).waitFor()
      assert.equal(await frames.count(), 0)
      assert.ok(await iframePanel.getByRole('button', { name: /^15\./ }).isDisabled())
      console.log('PASS: unavailable checkpoint storage prevents automated setup from opening any iframe')
      console.log('PASS: cross-site File supply with OPFS denial, JSPI range observations, invalid metadata rejection, output/state equality, cleanup and cache preservation')
      return
    }
    assert.equal(await iframePanel.getByRole('button', { name: /^15\./ }).isDisabled(), true)
    assert.equal(await iframePanel.getByRole('button', { name: /^16\./ }).isDisabled(), true)
    assert.equal(await iframePanel.getByRole('button', { name: /^19\./ }).isDisabled(), true)
    await iframePanel.getByRole('combobox', { name: 'iframe の WASM ランタイム' }).selectOption('Asyncify')
    const gpuCache = iframePanel.getByRole('combobox', { name: 'WebGPU ストレージバッファのキャッシュ方式' })
    assert.equal(await gpuCache.inputValue(), '')
    await gpuCache.selectOption('simple')
    await setAvailableBudget(0.001)
    await supply.click()
    await iframePanel.getByRole('alert').filter({ hasText: '管理対象メモリが予算を超えます' }).waitFor()
    await setAvailableBudget(32)
    await supply.click()
    await ranStaged()
    await iframePanel.getByRole('button', { name: /^12\./ }).click()
    const stagedLog = JSON.parse(await page.evaluate(() => navigator.clipboard.readText())).log
    const gpuStages = stagedLog.filter(entry => entry.phase.endsWith('WebGPU ステージ計測') && entry.values?.stage !== undefined)
    assert.deepEqual(gpuStages.map(entry => entry.values.storageBufferCacheMode), ['simple', 'simple', 'simple'])
    assert(gpuStages.every(entry => entry.values.sessionsCreated === 1 && entry.values.sessionsReleased === 1))
    const phases = stagedLog.filter(entry => /^(グラフ準備と転送|外部重み転送|セッション・GPU・推論・解放) (開始|完了)$/.test(entry.phase))
    assert.equal(phases.length, 18)
    for (let i = 0; i < phases.length; i += 2) {
      assert.equal(phases[i].values.started, phases[i + 1].values.started)
      if (i + 2 < phases.length) assert.ok(phases[i + 1].values.ended <= phases[i + 2].values.started)
    }
    assert.ok(stagedLog.some(entry => entry.phase.endsWith('詳細計測') &&
      entry.values.trace?.gpu?.peakBytesWithoutObservedDestroy > 0))
    assert.deepEqual(stagedLog.filter(entry => entry.phase.endsWith('セッション作成開始') &&
      entry.values.disabledOptimizers === 'ConstantFolding' && entry.values.stage !== undefined)
      .map(entry => entry.values.stage), [1, 2, 3])
    assert.ok(stagedLog.some(entry => entry.phase === '小型・分割前 · セッション作成開始' &&
      entry.values.disabledOptimizers === 'ConstantFolding'))
    for (const stage of [1, 2, 3]) {
      const sweeper = stagedLog.filter(entry => entry.values?.stage === stage)
      const session = sweeper.findIndex(entry => entry.phase.endsWith('セッション解放完了'))
      const gpu = sweeper.findIndex(entry => entry.phase.endsWith('GPU デバイス破棄要求完了'))
      const disk = sweeper.findIndex(entry => entry.phase.endsWith('一時 OPFS と Writer を解放'))
      assert.ok(session >= 0 && session < gpu && gpu < disk)
    }
    for (const stage of [1, 2, 3]) {
      const timeline = phases.filter(entry => entry.values.stage === stage)
      assert.deepEqual(timeline.map(entry => entry.phase), [
        'グラフ準備と転送 開始', 'グラフ準備と転送 完了', '外部重み転送 開始', '外部重み転送 完了',
        'セッション・GPU・推論・解放 開始', 'セッション・GPU・推論・解放 完了',
      ])
      assert.notEqual(timeline[0].values.context, timeline[4].values.context)
    }
    assert.equal(stagedLog.filter(entry => entry.phase === '外部重み転送設定' && entry.values.chunkSize <= 1048576).length, 3)
    for (const frame of page.frames().slice(1)) {
      assert.equal(await frame.evaluate(async () => {
        const root = await navigator.storage.getDirectory()
        try { await root.getDirectoryHandle('axforge-iframe-stage-temporary-v1'); return false }
        catch (error) { return error.name === 'NotFoundError' }
      }), true)
    }
    console.log('PASS: staged Asyncify exact outputs, phase serialization, budget refusal, bounded chunks and temporary OPFS cleanup')
    await gpuCache.selectOption('')
    if (await page.evaluate(() => typeof WebAssembly.Suspending === 'function' && typeof WebAssembly.promising === 'function')) {
      await setAvailableBudget(32)
      await iframePanel.getByRole('combobox', { name: 'iframe の WASM ランタイム' }).selectOption('JSPI')
      await supply.click()
      await ranStaged()
      console.log('PASS: staged JSPI virtual Blob range reads and exact outputs')
    }
    await iframePanel.getByRole('combobox', { name: 'iframe の WASM ランタイム' }).selectOption('Asyncify')
    await setAvailableBudget(32)
    const stageOne = () => page.frames().find(frame => frame.url().startsWith(stages[0].origin + stagePath))
    const retainedFile = 'retained-fixture'
    await stageOne().evaluate(async name => {
      const root = await navigator.storage.getDirectory()
      await (await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1', { create: true })).getFileHandle(name, { create: true })
    }, retainedFile)
    let heldWrite = false
    const writerRoute = stages[0].origin + stagePath + 'assets/weightWriter.worker-*.js'
    await context.route(writerRoute, async route => {
      const response = await route.fetch()
      await route.fulfill({ response, body: (await response.text()) +
        '\nconst holdWriteForTest = self.onmessage; self.onmessage = event => { if (event.data.kind !== "write") holdWriteForTest(event) };' })
      heldWrite = true
    })
    await supply.click()
    await iframePanel.getByText(/Stage 1 · 実行中/).waitFor()
    await stageOne().waitForFunction(async () => {
      const root = await navigator.storage.getDirectory()
      try {
        const dir = await root.getDirectoryHandle('axforge-iframe-stage-temporary-v1')
        await dir.getFileHandle('weights')
        return true
      } catch { return false }
    })
    assert.equal(heldWrite, true)
    await stop.click()
    await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()
    await context.unroute(writerRoute)
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    const kept = await stageOne().evaluate(async name => {
      const root = await navigator.storage.getDirectory()
      await (await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1')).getFileHandle(name)
      try { await root.getDirectoryHandle('axforge-iframe-stage-temporary-v1'); return false }
      catch (error) { return error.name === 'NotFoundError' }
    }, retainedFile)
    assert.equal(kept, true)
    console.log('PASS: cancellation during weight transfer deletes temporary OPFS and preserves existing cache')
    await stop.click()
    await iframePanel.getByRole('status').filter({ hasText: /^停止・解放済み/ }).waitFor()

    await input(1).fill(stages[0].origin + '/blank')
    await page.clock.install()
    await connect.click()
    await iframePanel.getByText(/Stage 1 · 接続中/).waitFor()
    await page.clock.fastForward(31_000)
    await iframePanel.getByText('Error: Stage 1 · connect がタイムアウトしました。', { exact: true }).first().waitFor()
    assert.equal(await frames.count(), 0)
    await input(1).fill(stages[0].origin + '/stale-heartbeat')
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    await page.clock.runFor(3500)
    await page.clock.fastForward(31_000)
    await iframePanel.getByText('Error: Stage 1 · ping がタイムアウトしました。', { exact: true }).waitFor()
    assert.equal(await frames.count(), 0)
    console.log('PASS: a pong with a stale run ID is ignored and heartbeat timeout tears down all stages')

    for (const [index, stage] of stages.entries()) await input(index + 1).fill(stage.origin + '/busy-heartbeat')
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    const mockFrames = page.frames().filter(frame => frame.url().includes('/busy-heartbeat'))
    const firstMock = mockFrames.find(frame => new URL(frame.url()).searchParams.get('stage') === '1')
    assert.equal(mockFrames.length, 3)
    await page.clock.runFor(8000)
    assert.deepEqual(await Promise.all(mockFrames.map(frame => frame.evaluate(() => window.pings))), [1, 1, 1])
    await environment.click()
    await firstMock.waitForFunction(() => window.finishProbe)
    await page.clock.fastForward(27_000)
    assert.equal(await frames.count(), 3)
    await Promise.all(mockFrames.map(frame => frame.evaluate(() => window.replyToPing())))
    await firstMock.evaluate(() => { window.finishProbe(); delete window.finishProbe })
    await ready.waitFor()
    await page.clock.runFor(3500)
    assert.deepEqual(await Promise.all(mockFrames.map(frame => frame.evaluate(() => window.pings))), [2, 2, 2])
    console.log('PASS: an in-flight idle ping cannot disconnect an active operation, stale pongs are ignored, and all heartbeats resume')
    await environment.click()
    await firstMock.waitForFunction(() => window.finishProbe)
    await page.clock.fastForward(31_000)
    await iframePanel.getByText('Error: Stage 1 · probe がタイムアウトしました。', { exact: true }).first().waitFor()
    assert.equal(await frames.count(), 0)
    console.log('PASS: the operation deadline tears down all stages when the probe never responds')

    await panel.getByRole('button', { name: '8. Sequential Worker Backend に戻す' }).click()
    assert.equal(await workerButton.isEnabled(), true)
    const previousRun = await page.evaluate(() => JSON.parse(localStorage.getItem('axforge-three-stage-v1'))?.id)
    assert.equal(await page.evaluate(() => navigator.locks.request('axforge-auto-diagnostics-v1', { ifAvailable: true }, lock => !!lock)), true)
    assert.equal(page.workers().filter(worker => /stage\.worker-|weightWriter\.worker-/.test(worker.url())).length, 0)
    await workerButton.click()
    // Use the UI completion event in real time rather than requestAnimationFrame
    // polling under the simulated heartbeat clock. Surface failures immediately.
    const sequentialResult = panel.getByRole('status').filter({ hasText: /小型モデルの比較 · (成功|失敗|中断)/ })
    await sequentialResult.waitFor({ timeout: 90_000 })
    assert.match(await sequentialResult.innerText(), /成功/)
    const journal = await page.evaluate(() => JSON.parse(localStorage.getItem('axforge-three-stage-v1')))
    assert.notEqual(journal.id, previousRun)
    assert.deepEqual(journal.result, [8, 11, 14, 17])
    console.log('PASS: connect timeout, cleanup and ability to run Sequential Worker again')
    await page.reload()
    const reopened = await open(page)
    await reopened.getByRole('button', { name: '8. Cross-Site Iframe Backend を選択' }).click()
    const reopenedIframe = reopened.getByRole('region', { name: '別サイト iframe 診断' })
    await reopenedIframe.getByText(/前回の記録/).waitFor()
    await reopenedIframe.getByRole('button', { name: /^12\./ }).click()
    await reopenedIframe.getByText('iframe 診断ログをコピーしました。', { exact: true }).waitFor()
    const exported = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
    assert.equal(exported.checkpoint.outcome, 'failed')
    assert.match(exported.checkpoint.error, /probe がタイムアウト/)
    assert.equal(exported.interrupted.outcome, 'failed')
    assert.notEqual(exported.interrupted.started, exported.checkpoint.started)
    console.log('PASS: current and earlier interrupted checkpoints can be exported after page reload')
  } finally {
    await browser?.close()
    await Promise.all(stages.map(({ server }) => new Promise(resolve => server.close(resolve))))
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
