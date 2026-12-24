// Production browser test. Synthetic cache unless AXFORGE_TOKENIZER_DIR supplies pinned files.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { chromium } = require('playwright')

const base = process.env.TEST_URL || 'http://127.0.0.1:4173/AxForge/'
const directory = process.env.AXFORGE_TOKENIZER_DIR
const baseline = process.env.TEST_TOKENIZER_BASELINE === '1'
const dist = process.env.TEST_STAGE_DIST || path.resolve(__dirname, '../dist')
const model = {
  version: '1.0', truncation: null, padding: null, normalizer: null, post_processor: null, decoder: null,
  model: { type: 'WordLevel', vocab: { '[UNK]': 0, hello: 1, a: 2, '<|im_start|>': 3, '<|im_end|>': 4 }, unk_token: '[UNK]' },
  pre_tokenizer: { type: 'WhitespaceSplit' },
  added_tokens: [{ id: 3, content: '<|im_start|>', special: true }, { id: 4, content: '<|im_end|>', special: true }],
}
const config = { tokenizer_class: 'PreTrainedTokenizerFast', unk_token: '[UNK]', bos_token: '<|im_start|>',
  eos_token: '<|im_end|>', chat_template: '{% if not enable_thinking %}{% for message in messages %}{{ bos_token }} {{ message.role }} {{ message.content }} {{ eos_token }} {% endfor %}{% endif %}{% if add_generation_prompt %}hello{% endif %}' }
const files = directory ? Object.fromEntries(['tokenizer.json', 'tokenizer_config.json', 'chat_template.jinja', 'config.json', 'generation_config.json']
  .filter(name => fs.existsSync(path.join(directory, name))).map(name => [name, fs.readFileSync(path.join(directory, name), 'utf8')]))
  : { 'tokenizer.json': JSON.stringify(model), 'tokenizer_config.json': JSON.stringify(config),
    'config.json': JSON.stringify({ model_type: 'qwen3_5', text_config: { eos_token_id: 3 } }),
    'generation_config.json': JSON.stringify({ eos_token_id: [4, 0] }) }
const expected = Object.fromEntries(Object.entries(files).map(([name, source]) => [name, {
  kind: 'lfs-sha256', hex: createHash('sha256').update(source).digest('hex'),
}]))

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'] })
  try {
    const page = await browser.newPage()
    const requests = []
    page.on('request', request => requests.push(request.url()))
    await page.goto(base)
    const identity = await page.evaluate(() => fetch('axforge-build.json').then(response => response.json()))
    await page.evaluate(async ({ files, expected, revision }) => {
      const root = await navigator.storage.getDirectory()
      const directory = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1', { create: true })
      async function write(name, value) {
        const writer = await (await directory.getFileHandle(name, { create: true })).createWritable()
        await writer.write(value)
        await writer.close()
      }
      const sizes = {}
      for (const [name, value] of Object.entries(files)) {
        sizes[name] = new TextEncoder().encode(value).byteLength
        await write(revision + '-' + name, value)
      }
      await write('manifest.json', JSON.stringify({ revision, files: sizes, digests: expected }))
    }, { files, expected, revision: identity.revision })
    await page.getByRole('button', { name: '推論検証', exact: true }).click()
    await page.getByRole('button', { name: '1. 三段階推論実験', exact: true }).click()
    await page.getByRole('button', { name: 'Tokenizer の互換性を比較' }).click()
    await page.waitForFunction(() => {
      const journal = JSON.parse(localStorage.getItem('axforge-three-stage-v1'))
      return journal?.check === 'tokenizer' && journal.outcome !== 'running'
    })
    const journal = await page.evaluate(() => JSON.parse(localStorage.getItem('axforge-three-stage-v1')))
    assert.equal(journal.outcome, 'success', journal.error)
    assert.equal(journal.result.length, baseline ? 12 : 15)
    if (!baseline) {
      assert(journal.result.every(entry => entry.streamPrefixes > 0))
      if (!directory) assert(journal.result.every(entry => entry.eosVerified))
    }
    assert(journal.result.some(entry => entry.accepted) && journal.result.some(entry => !entry.accepted))
    const candidate = journal.events.find(event => event.phase.endsWith('Tokenizer 独立経路計測')).values
    const old = journal.events.find(event => event.phase.endsWith('Tokenizer ORT 構成計測')).values
    assert.equal(candidate.moduleLoads, 0)
    assert.equal(candidate.wasmInstancesObserved, 0)
    assert.equal(candidate.gpuDeviceCreations, 0)
    assert.equal(old.moduleLoads, 1)
    assert.equal(old.wasmInstancesObserved, 0)
    assert(!requests.some(url => url.includes('huggingface.co') || /\.wasm(?:\?|$)/.test(url)))
    const snapshots = journal.events.find(event => event.phase.endsWith('Tokenizer OPFS 照合計測'))?.values
    if (!baseline) {
      assert.equal(snapshots.requiredFileSnapshots, 2)
      assert(snapshots.reusedFileSnapshots >= 2)
    }
    const entry = fs.readdirSync(path.join(dist, 'assets')).find(name => /^stage\.worker-.*\.js$/.test(name))
    assert(entry)
    const staged = await page.evaluate(async entry => {
      const timed = async job => {
        const started = performance.now()
        const worker = new Worker(new URL('assets/' + entry, location.href), { type: 'module' })
        let timer
        const events = []
        try {
          const result = await new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Tokenizer Worker timeout')), 60_000)
            worker.onerror = event => reject(new Error(event.message))
            worker.onmessage = ({ data }) => {
              if (data.identity) worker.postMessage({ id: 'tokenizer-test', job })
              else if (data.event) events.push(data.event)
              else if (data.error) resolve({ error: data.error })
              else resolve(data.result)
            }
          })
          return { ...result, milliseconds: performance.now() - started, events }
        } finally {
          clearTimeout(timer)
          worker.terminate()
        }
      }
      const input = await timed({ kind: 'tokenize', prompt: 'hello a' })
      const output = await timed({ kind: 'decode', ids: input.ids })
      const overlong = await timed({ kind: 'tokenize', prompt: ' a'.repeat(512) })
      return { input: input.ids, decoded: output.text, rejected: overlong.error, inputMilliseconds: input.milliseconds,
        decodeMilliseconds: output.milliseconds, inputTensors: input.events.find(event => event.phase === 'Tokenizer 入力準備')?.values.inputTensorsCreated }
    }, entry)
    assert(staged.input?.length)
    assert.equal(typeof staged.decoded, 'string')
    assert.match(staged.rejected, /128/)
    if (!baseline) assert.equal(staged.inputTensors, 0)
    console.log(JSON.stringify({ fixture: directory ? 'provided' : 'synthetic', candidate, old, snapshots, staged,
      reference: journal.events.find(event => event.phase.endsWith('Tokenizer 従来経路計測')).values,
      cases: journal.result }))
    if (!directory && !baseline) {
      const original = files['tokenizer.json']
      // Preserve the byte length while making the cached data fail its recorded digest.
      const changed = original.replace('"1.0"', '"2.0"')
      await page.evaluate(async ({ revision, changed }) => {
        const root = await navigator.storage.getDirectory()
        const directory = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1')
        const writer = await (await directory.getFileHandle(revision + '-tokenizer.json')).createWritable()
        await writer.write(changed)
        await writer.close()
      }, { revision: identity.revision, changed })
      await page.getByRole('button', { name: 'Tokenizer の互換性を比較' }).click()
      const failed = await page.waitForFunction(id => {
        const next = JSON.parse(localStorage.getItem('axforge-three-stage-v1'))
        return next?.id !== id && next?.outcome === 'failed' && next
      }, journal.id)
      const result = await failed.jsonValue()
      assert.match(result.error, /キャッシュ.*tokenizer.json/)
      assert(!result.events.some(event => event.phase.endsWith('Tokenizer 従来経路計測')))
      const after = await page.evaluate(async revision => {
        const root = await navigator.storage.getDirectory()
        const directory = await root.getDirectoryHandle('axforge-qwen35-4b-onnx-v1')
        const read = async name => (await (await directory.getFileHandle(name)).getFile()).text()
        return { tokenizer: await read(revision + '-tokenizer.json'), manifest: JSON.parse(await read('manifest.json')) }
      }, identity.revision)
      assert.equal(after.tokenizer, changed)
      assert.deepEqual(after.manifest.digests, expected)
      console.log('PASS: equal-size corruption is refused and the cached files are left intact')
    }
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
