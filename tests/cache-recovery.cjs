// Run against npm run dev, with Playwright available on NODE_PATH.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { chromium } = require('playwright')

const base = process.env.CACHE_TEST_URL || 'http://127.0.0.1:5173/'
const revision = 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624'
const workerSource = `
  import { downloadFile, inventoryCacheFiles, verifyManifest, writeManifest } from 'STORAGE_MODULE';
  self.onmessage = async ({data: { revision, path, response, action, options }}) => {
    const controller = new AbortController()
    let range
    const ranges = []
    const responses = Array.isArray(response) ? [...response] : [response]
    if (options?.quota) {
      const original = FileSystemFileHandle.prototype.createWritable
      FileSystemFileHandle.prototype.createWritable = async function () {
        const writer = await original.call(this)
        const write = writer.write.bind(writer)
        writer.write = async data => {
          await write(data)
          throw new DOMException('fixture', 'QuotaExceededError')
        }
        return writer
      }
    }
    if (options?.unsupportedMove) {
      FileSystemFileHandle.prototype.move = async (directory, name) => {
        if (directory.kind !== 'directory' || typeof name !== 'string') throw Error('wrong move signature')
        throw new DOMException('fixture', 'NotSupportedError')
      }
    }
    self.fetch = async (_url, options) => {
      range = options.headers?.Range
      ranges.push(range)
      const reply = responses.shift()
      if (!reply) throw new Error('unexpected network request')
      const { text, status = 200, headers, interrupt, url } = reply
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
      const result = new Response(body, { status, headers })
      if (url) {
        if (options.redirect !== 'follow') throw Error('redirect not followed')
        Object.defineProperty(result, 'url', { value: url })
      }
      return result
    }
    try {
      let result
      if (action === 'inventory') result = await inventoryCacheFiles()
      else if (action === 'manifest') {
        await writeManifest({ revision, files: path, ...options }, controller.signal)
        result = true
      } else if (action === 'verify') {
        await verifyManifest(path, () => {}, controller.signal)
        result = true
      } else result = await downloadFile(revision, path, options?.size ?? 6, controller.signal, () => {}, options?.digest)
      self.postMessage({ result, range, ...(ranges.length > 1 ? { ranges } : {}) })
    } catch (error) {
      self.postMessage({ error: String(error), range })
    }
  }
`

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    await page.route('**/opfs-test.html', route => route.fulfill({ contentType: 'text/html', body: '<title>OPFS test</title>' }))
    await page.goto(new URL('opfs-test.html', base).href)
    const folder = 'axforge-qwen35-4b-onnx-v1'
    const call = (path, response, action, options) => page.evaluate(({ workerSource, revision, path, response, action, options }) =>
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
        worker.postMessage({ revision, path, response, action, options })
      }), { workerSource, revision, path, response, action, options })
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

    assert.match((await call(invalid, { ...ranged('def'), headers: { 'Content-Range': 'bytes 3-5/6', 'Content-Length': '2' } })).error, /Content-Range/)
    assert.equal(await file(partial(invalid)), 'abc')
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
    const sha256 = data => ({ kind: 'lfs-sha256', hex: createHash('sha256').update(data).digest('hex') })
    const git = data => ({ kind: 'git-blob-sha1', hex: createHash('sha1').update('blob ' + Buffer.byteLength(data) + '\0').update(data).digest('hex') })

    for (const [path, digest] of [['git.onnx', git('abcdef')], ['lfs.onnx', sha256('abcdef')]]) {
      await file(name(path), 'ABCDEF')
      assert.equal((await call(path, { text: 'abcdef' }, undefined, { digest })).result, 6)
      await assertComplete(path)
      const digests = { [path]: digest }
      assert.equal((await call({ [path]: 6 }, undefined, 'manifest', { digests })).result, true)
      const manifest = JSON.parse(await file('manifest.json'))
      await file(name(path), 'xxxxxx')
      assert.match((await call(manifest, undefined, 'verify')).error, /公式ハッシュ/)
      assert.match((await call({ [path]: 6 }, undefined, 'manifest', { digests })).error, /公式ハッシュ/)
      assert.deepEqual(JSON.parse(await file('manifest.json')), manifest)
    }

    const poisoned = 'poisoned.onnx'
    const digest = sha256('abcdef')
    await file(partial(poisoned), 'abx')
    assert.match((await call(poisoned, ranged('def'), undefined, { digest })).error, /公式ハッシュ/)
    assert.equal(await file(name(poisoned)), null)
    assert.equal((await call(poisoned, { text: 'abcdef' }, undefined, { digest })).result, 6)
    await assertComplete(poisoned)

    const almost = 'almost.onnx'
    assert.equal((await call(almost, { text: 'abcdef', interrupt: 'terminate' })).held, true)
    assert.equal(await file(partial(almost)), 'abcde')
    assert.equal(await file(name(almost)), null)
    assert.equal((await call(almost, ranged('f', 'bytes 5-5/6'))).result, 6)
    await assertComplete(almost)

    for (const status of [206, 416]) {
      const path = 'fallback-' + status + '.onnx'
      await file(partial(path), 'abc')
      const result = await call(path, [{ status, text: 'BAD' }, { text: 'abcdef' }])
      assert.deepEqual(result.ranges, ['bytes=3-', undefined])
      await assertComplete(path)
    }
    await file(partial('mismatch.onnx'), 'abx')
    assert.match((await call('mismatch.onnx', { text: 'abcdef' })).error, /途中データが配布ファイルと一致/)
    assert.equal(await file(partial('mismatch.onnx')), 'ab')
    assert.equal(await file(name('mismatch.onnx')), null)

    assert.equal((await call('secure-cdn.onnx', { text: 'abcdef', url: 'https://cdn.example.test/signed' })).result, 6)
    assert.match((await call('insecure-cdn.onnx', { text: 'abcdef', url: 'http://cdn.example.test/signed' })).error, /HTTPS/)
    assert.equal(await file(name('insecure-cdn.onnx')), null)

    assert.equal((await call('no-move.onnx', { text: 'abcdef' }, undefined, { unsupportedMove: true })).result, 6)
    await assertComplete('no-move.onnx')

    const quota = 'quota.onnx'
    await file(name(quota), 'old')
    await file(partial(quota), 'abcdef')
    assert.match((await call(quota, undefined, undefined, { quota: true })).error, /QuotaExceededError/)
    assert.equal(await file(name(quota)), 'old')
    assert.equal(await file(partial(quota)), 'abcdef')
    assert.equal((await call(quota)).result, 6)
    await assertComplete(quota)

    const multi = 'a'.repeat(1024 * 1024 + 257)
    assert.equal((await call('multi.onnx', { text: multi }, undefined, { digest: sha256(multi), size: multi.length })).result, multi.length)
    console.log('PASS: digests, same-size corruption, persisted manifest mismatch, withheld final byte, hidden Range, 416, prefix mismatch, quota and bounded multi-chunk read')
    console.log('PASS: OPFS download, legacy preservation, abort/disconnect/Worker termination, Range resume/fallback, invalid Content-Range body sizes, and manifest verification')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
