// Build with VITE_IFRAME_PARENT_ORIGINS=http://127.0.0.1:4173 and --base=/AxForge/.
// Run with a preview at http://127.0.0.1:4173/AxForge/ and Playwright/Chromium installed.
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFile } = require('node:fs/promises')
const { resolve, extname, sep } = require('node:path')
const { chromium } = require('playwright')

const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const basePath = new URL(base).pathname
const parentOrigin = new URL(base).origin
const dist = resolve(__dirname, '../dist')
const contentTypes = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.wasm': 'application/wasm' }

async function stageServer() {
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname
    const file = resolve(dist, path.slice(basePath.length))
    if (path === '/blank') return response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html>')
    if (path === '/stale-heartbeat') {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><script>
        window.addEventListener('message', ({ source, origin, data, ports }) => {
          if (source !== parent || origin !== ${JSON.stringify(parentOrigin)} || data.kind !== 'connect') return
          const port = ports[0]
          port.postMessage({ ...data, kind: 'connected' })
          port.onmessage = ({ data }) => {
            if (data.kind === 'init') port.postMessage({ ...data, kind: 'ready' })
            if (data.kind === 'ping') port.postMessage({ ...data, kind: 'pong', runId: 99 })
            if (data.kind === 'release') port.close()
          }
        })
      </script>`)
    }
    try {
      if (!path.startsWith(basePath) || !file.startsWith(dist + sep)) return response.writeHead(404).end()
      const bytes = await readFile(file)
      response.writeHead(200, { 'content-type': contentTypes[extname(file)] || 'application/octet-stream' }).end(bytes)
    } catch {
      response.writeHead(404).end()
    }
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  return { server, origin: 'http://127.0.0.1:' + server.address().port }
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
  const endpoint = origin + basePath + 'iframe-stage.html?stage=1'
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
      frames[0].postMessage({ version: 1, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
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
      parent.frames[0].postMessage({ version: 1, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
      const result = await heard
      channel.port1.close()
      return result
    }, origin)
    assert.equal(wrongSource, false)

    const result = await page.evaluate(async origin => {
      const channel = new MessageChannel()
      const messages = []
      let receive
      channel.port1.onmessage = ({ data }) => {
        messages.push([data.kind, data.requestId, data.runId])
        receive?.()
      }
      const send = (kind, requestId, runId = 0, fields = {}, transfer = []) => {
        channel.port1.postMessage({ version: 1, stage: 1, kind, requestId, runId, ...fields }, transfer)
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
      frames[0].postMessage({ version: 1, stage: 1, kind: 'connect', requestId: 1, runId: 0 }, origin, [channel.port2])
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
    }, origin)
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
    for (const stage of [1, 2, 3]) stages.push(await stageServer())
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox', '--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'],
    })
    const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] })
    await checkProtocol(context, stages[0].origin, stages[1].origin)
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
    for (const [index, { origin }] of stages.entries()) await input(index + 1).fill(origin + basePath + 'iframe-stage.html')
    await connect.click()
    await iframePanel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    assert.equal(await frames.count(), 3)
    for (const { origin } of stages) await iframePanel.getByText(new RegExp('待機中.*' + origin)).waitFor()
    for (let i = 0; i < 2; i++) {
      await run.click()
      await iframePanel.getByText('小型比較合格 · 出力 8, 11, 14, 17', { exact: true }).waitFor({ timeout: 45_000 })
    }
    await iframePanel.getByRole('button', { name: /^12\./ }).click()
    await iframePanel.getByText('iframe 診断ログをコピーしました。').waitFor()
    const log = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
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

    const workerRoute = stages[0].origin + basePath + 'assets/stage.worker-*.js'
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

    await panel.getByRole('button', { name: '8. Sequential Worker Backend に戻す' }).click()
    assert.equal(await workerButton.isEnabled(), true)
    await workerButton.click()
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('axforge-three-stage-v1'))?.outcome === 'success')
    console.log('PASS: connect timeout, cleanup and ability to run Sequential Worker again')
  } finally {
    await browser?.close()
    await Promise.all(stages.map(({ server }) => new Promise(resolve => server.close(resolve))))
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
