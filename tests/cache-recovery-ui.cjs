// Run against a production preview built with --base=/AxForge/.
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { chromium } = require('playwright')
const { setTimeout: wait } = require('node:timers/promises')

const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const revision = 'bb072268d0912bdc5cf4f41c8c6f53a03fd68624'
const directory = 'axforge-qwen35-4b-onnx-v1'
const graph = 'onnx/decoder_model_merged_q4f16.onnx'
const large = 'onnx/decoder_model_merged_q4f16.onnx_data'
const original = 'onnx/embed_tokens_q4f16.onnx'
const assets = {
  'config.json': JSON.stringify({
    model_type: 'qwen3_5', architectures: ['Qwen3_5ForConditionalGeneration'],
    text_config: { model_type: 'qwen3_5_text', num_hidden_layers: 1, hidden_size: 4, num_attention_heads: 1, num_key_value_heads: 1 },
  }),
  [graph]: 'mock decoder',
  [large]: '0123456789',
  [large + '_1']: 'decoder shard 1',
  [original]: 'old correct embedding',
  'onnx/embed_tokens_q4f16.onnx_data': 'embedding weights',
  'tokenizer.json': '{}',
  'tokenizer_config.json': '{}',
}
const name = path => revision + '-' + path.replace('/', '~')
const sha256 = data => createHash('sha256').update(data).digest('hex')
const gitBlob = data => createHash('sha1').update('blob ' + Buffer.byteLength(data) + '\0').update(data).digest('hex')
const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Content-Range' }

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(base)
    const read = (filename, data) => page.evaluate(async ({ directory, filename, data }) => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(directory, { create: true })
      try {
        const file = await dir.getFileHandle(filename, { create: data !== undefined })
        if (data !== undefined) {
          const writer = await file.createWritable()
          await writer.write(data)
          await writer.close()
        }
        return (await file.getFile()).text()
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error
        return null
      }
    }, { directory, filename, data })

    await read(name(original), assets[original])
    await read('@partial-' + name(large), '0123')
    await read('manifest.json', '{')
    let metadataBlocked = true
    let fail = true
    let hold = false
    let verifyCalls = 0
    let paused
    const requests = []
    await context.route('https://huggingface.co/**', async route => {
      const url = new URL(route.request().url())
      if (url.pathname.includes('/api/models/')) {
        assert.ok(url.pathname.endsWith('/revision/' + revision))
        if (metadataBlocked) return route.fulfill({ status: 403, headers })
        return route.fulfill({ headers, json: { sha: revision, siblings: Object.entries(assets).map(([rfilename, data]) => ({
          rfilename, size: Buffer.byteLength(data),
          ...(rfilename === original ? { blobId: gitBlob(data) } :
            rfilename === large ? { blobId: '0'.repeat(40), lfs: { sha256: sha256(data) } } : {}),
        })) } })
      }
      const path = url.pathname.split('/resolve/' + revision + '/')[1]
      const range = route.request().headers().range
      requests.push({path, range})
      assert.ok(path in assets, url.href)
      if (path === large && fail) return route.fulfill({ status: 403, headers })
      if (path === large && hold) {
        await new Promise(resolve => { paused = resolve })
        return route.abort().catch(() => {})
      }
      if (!range) return route.fulfill({ body: assets[path], headers })
      assert.equal(range, 'bytes=4-')
      return route.fulfill({ status: 206, body: assets[path].slice(4), headers: { ...headers, 'Content-Range': 'bytes 4-9/10' } })
    })
    // Substitute only the production graph verifier. The recovery Worker, OPFS,
    // manifest publication, UI handoff, and controller lock run unchanged.
    await context.route('**/assets/stage.worker-*.js', route => {
      verifyCalls++
      return route.fulfill({ contentType: 'text/javascript', body: `
        self.onmessage = async ({data}) => {
          if (data.job.kind !== 'verify') throw Error('unexpected real inference')
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(${JSON.stringify(directory)})
          const manifest = JSON.parse(await (await (await dir.getFileHandle('manifest.json')).getFile()).text())
          if (manifest.revision !== ${JSON.stringify(revision)}) throw Error('unverified revision')
          for (const [path, size] of Object.entries(${JSON.stringify(Object.fromEntries(Object.entries(assets).map(([path, data]) => [path, Buffer.byteLength(data)])))})) {
            if (manifest.files[path] !== size) throw Error('incomplete manifest')
          }
          self.postMessage({id: data.id, result: {hashes: ['mock-1', 'mock-2', 'mock-3']}})
        }
      ` })
    })

    async function open() {
      await page.getByRole('button', { name: '推論検証', exact: true }).click()
      await page.getByRole('button', { name: '三段階推論実験', exact: true }).click()
      const panel = page.getByRole('region', { name: '三段階推論実験' })
      const cache = panel.getByRole('region', { name: '固定モデルキャッシュ復旧' })
      const repair = cache.getByRole('button', { name: '不足分を復旧 / 再開' })
      await repair.waitFor()
      return { panel, cache, repair }
    }

    let { panel, cache, repair } = await open()
    await cache.getByText('manifest 破損・形式不正', { exact: true }).waitFor()
    assert.equal(await panel.getByRole('button', { name: '3. 実 4B 1 トークン' }).isDisabled(), true)
    assert.equal(verifyCalls, 0)
    await cache.getByRole('button', { name: '公式サイズとキャッシュを調査' }).click()
    await cache.getByRole('alert').filter({ hasText: 'HTTP 403' }).waitFor()
    await cache.getByText(/必要総容量 未確認/).waitFor()
    assert.equal(requests.length, 0)
    metadataBlocked = false
    await repair.click()
    await cache.getByRole('alert').filter({ hasText: 'HTTP 403' }).waitFor()
    assert.equal(await read('manifest.json'), '{')
    assert.equal(await read(name(original)), assets[original])
    fail = false
    hold = true
    await repair.click()
    await cache.getByText('再開位置 4 B', { exact: true }).waitFor()
    await cache.getByText(/取得中 .*onnx_data · 4 B \/ 10 B · 40%/).waitFor()
    const denominator = Object.values(assets).reduce((sum, entry) => sum + Buffer.byteLength(entry), 0)
    const durable = Buffer.byteLength(assets['config.json']) + Buffer.byteLength(assets[graph]) + Buffer.byteLength(assets[original]) + Buffer.byteLength(assets['onnx/embed_tokens_q4f16.onnx_data']) + 4
    const all = cache.getByRole('progressbar', { name: 'キャッシュ復旧の全体進捗' })
    assert.equal(Number(await all.getAttribute('value')), durable)
    assert.equal(Number(await all.getAttribute('max')), denominator)
    assert.equal(await repair.isDisabled(), true)
    assert.equal(await panel.getByRole('button', { name: '2. 既存キャッシュ・3 グラフ検証' }).isDisabled(), true)
    const lock = await page.evaluate(() => navigator.locks.request('axforge-qwen35-4b', { ifAvailable: true }, lock => !!lock))
    assert.equal(lock, false)
    await cache.getByRole('button', { name: '取得を中断' }).click()
    await cache.getByText(/ユーザー操作で取得を中断|キャッシュ Worker を終了/).waitFor()
    paused?.()
    assert.equal(await read('@partial-' + name(large)), '0123')
    assert.equal(verifyCalls, 0)

    await page.reload()
    ;({ panel, cache, repair } = await open())
    await cache.getByText('前回のキャッシュ復旧記録').waitFor()
    await cache.getByText(/再開位置 4 B/).waitFor()
    hold = false
    // A previous Worker releases the Web Lock when the page leaves.
    for (let attempt = 0; attempt < 20; attempt++) {
      if (await page.evaluate(() => navigator.locks.request('axforge-qwen35-4b', { ifAvailable: true }, lock => !!lock))) break
      await wait(50)
    }
    await repair.click()
    await panel.getByText(/グラフ検証: 合格/).waitFor()
    assert.equal(verifyCalls, 1)
    assert.equal(await read(name(large)), assets[large])
    assert.equal(await read(name(original)), assets[original])
    assert.ok(requests.filter(request => request.path === large).every(request => request.range === 'bytes=4-'))
    assert.equal(requests.some(request => request.path === original), false)
    assert.equal(await cache.getByText('全体進捗 100%', { exact: true }).count(), 1)
    await cache.getByText(/公式ハッシュ一致 2 件.*完全性未確認 6 件/).waitFor()
    const manifest = JSON.parse(await read('manifest.json'))
    assert.equal(manifest.digests[original].kind, 'git-blob-sha1')
    assert.equal(manifest.digests[large].hex, sha256(assets[large]))
    console.log('PASS: UI recovery, HTTP retry, stop, reload/resume, exact progress, Web Lock, cache preservation and simulated verifier handoff')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
