// Run against npm run dev, with Playwright available on NODE_PATH.
const assert = require('node:assert/strict')
const { chromium } = require('playwright')

const base = process.env.CACHE_TEST_URL || 'http://127.0.0.1:5173/'
const revision = 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624'
const workerSource = `
  import { downloadFile, inventoryCacheFiles, writeManifest } from 'STORAGE_MODULE';
  self.onmessage = async ({data: { revision, path, response, action }}) => {
    const controller = new AbortController()
    let range
    self.fetch = async (_url, options) => {
      range = options.headers?.Range
      if (!response) throw new Error('unexpected network request')
      const { text, status = 200, headers, interrupt } = response
      const body = new ReadableStream({
        start(stream) {
          stream.enqueue(new TextEncoder().encode(text))
          if (!interrupt) stream.close()
          else setTimeout(() => {
            if (interrupt === 'abort') {
              controller.abort()
              stream.close()
            } else if (interrupt === 'disconnect') stream.error(new Error('disconnected'))
            else self.postMessage({ held: true })
          }, 100)
        },
      })
      return new Response(body, { status, headers })
    }
    try {
      let result
      if (action === 'inventory') result = await inventoryCacheFiles()
      else if (action === 'manifest') {
        await writeManifest({ revision, files: path }, controller.signal)
        result = true
      } else result = await downloadFile(revision, path, 6, controller.signal, () => {})
      self.postMessage({ result, range })
    } catch (error) {
      self.postMessage({ error: String(error), range })
    }
  }
`

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    await page.goto(base)
    const folder = 'axforge-qwen35-4b-onnx-v1'
    const call = (path, response, action) => page.evaluate(({ workerSource, revision, path, response, action }) =>
      new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([workerSource.replace('STORAGE_MODULE', new URL('/src/inference/storage.ts', location.href).href)], { type: 'text/javascript' }))
        const worker = new Worker(url, { type: 'module' })
        const finish = (callback, value) => {
          clearTimeout(timer)
          worker.terminate()
          URL.revokeObjectURL(url)
          callback(value)
        }
        const timer = setTimeout(() => finish(reject, new Error('cache Worker timed out')), 10000)
        worker.onmessage = ({ data }) => finish(resolve, data)
        worker.onerror = (error) => finish(reject, new Error(error.message))
        worker.postMessage({ revision, path, response, action })
      }), { workerSource, revision, path, response, action })
    const name = path => revision + '-' + path.replace('/', '~')
    const file = (filename, contents) => page.evaluate(async ({ folder, filename, contents }) => {
      const root = await navigator.storage.getDirectory()
      const dir = await root.getDirectoryHandle(folder, { create: true })
      try {
        const handle = await dir.getFileHandle(filename, { create: contents !== undefined })
        if (contents !== undefined) {
          const writer = await handle.createWritable()
          await writer.write(contents)
          await writer.close()
        }
        return await (await handle.getFile()).text()
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error
        return null
      }
    }, { folder, filename, contents })
    const partial = path => '@partial-' + name(path)
    const assertComplete = async (path, expected = 'abcdef') => {
      assert.equal(await file(name(path)), expected)
      assert.equal(await file(partial(path)), null)
    }
    const ranged = (text, range = 'bytes 3-5/6') => ({ text, status: 206, headers: { 'Content-Range': range } })

    assert.equal((await call('normal.onnx', { text: 'abcdef' })).result, 6)
    await assertComplete('normal.onnx')
    const existing = 'onnx/embed.onnx'
    await file(name(existing), 'legacy')
    assert.deepEqual(await call(existing), { result: 6, range: undefined })
    await assertComplete(existing, 'legacy')

    for (const interrupt of ['abort', 'disconnect', 'terminate']) {
      const path = interrupt + '.onnx'
      const result = await call(path, { text: 'abc', interrupt })
      if (interrupt === 'terminate') assert.equal(result.held, true)
      else assert.ok(result.error, JSON.stringify(result))
      assert.equal(await file(name(path)), null)
      assert.equal(await file(partial(path)), 'abc')
      assert.deepEqual(await call(path, ranged('def')), { result: 6, range: 'bytes=3-' })
      await assertComplete(path)
    }

    const fallback = 'fallback.onnx'
    await file(partial(fallback), 'abc')
    await file(name(fallback), 'old')
    assert.match((await call(fallback, { text: 'ab', interrupt: 'disconnect' })).error, /disconnected/)
    assert.equal(await file(partial(fallback)), 'abc')
    assert.equal(await file(name(fallback)), 'old')
    assert.deepEqual(await call(fallback, { text: 'abcdef' }), { result: 6, range: 'bytes=3-' })
    await assertComplete(fallback)

    const invalid = 'invalid.onnx'
    await file(partial(invalid), 'abc')
    for (const range of ['bytes 2-5/6', 'bytes 3-4/6', 'bytes 3-5/7', 'bytes 3-5/*', 'invalid']) {
      assert.match((await call(invalid, ranged('def', range))).error, /Content-Range/)
      assert.equal(await file(partial(invalid)), 'abc')
      assert.equal(await file(name(invalid)), null)
    }

    assert.match((await call(invalid, ranged('defg'))).error, /取得サイズ/)
    assert.equal(await file(partial(invalid)), 'abc')
    assert.match((await call(invalid, ranged('d'))).error, /取得サイズ/)
    assert.equal(await file(partial(invalid)), 'abcd')
    assert.equal(await file(name(invalid)), null)
    const manifestFiles = { [existing]: 6, [invalid]: 6 }
    await file('manifest.json', 'previous manifest bytes')
    assert.match((await call(manifestFiles, undefined, 'manifest')).error, /ファイルがありません/)
    assert.equal(await file('manifest.json'), 'previous manifest bytes')
    assert.deepEqual(await call(invalid, { text: 'ef', status: 206, headers: { 'Content-Range': 'bytes 4-5/6' } }),
      { result: 6, range: 'bytes=4-' })
    assert.equal((await call(manifestFiles, undefined, 'manifest')).result, true)
    assert.deepEqual(JSON.parse(await file('manifest.json')), { revision, files: manifestFiles })
    await file(partial('unfinished.onnx'), 'abcd')
    await assertComplete(existing, 'legacy')
    const inventory = (await call(null, null, 'inventory')).result
    assert.ok(inventory.some(entry => entry.name === partial('unfinished.onnx') && entry.size === 4))
    assert.ok(inventory.some(entry => entry.name === name(existing) && entry.size === 6))
    console.log('PASS: OPFS download, legacy preservation, abort/disconnect/Worker termination, Range resume/fallback, invalid Content-Range body sizes, and manifest verification')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
