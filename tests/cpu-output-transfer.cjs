const assert = require('node:assert/strict')
const { registerHooks } = require('node:module')
const { describe, it } = require('node:test')

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './tensors' && context.parentURL?.endsWith('/outputPackets.ts')) specifier += '.ts'
    return next(specifier, context)
  },
})

const heap = new WebAssembly.Memory({ initial: 1 }).buffer

function tensor(data, { location = 'cpu', type = 'bool', dims = [data.length] } = {}) {
  const calls = []
  return {
    type, dims, location, data, calls,
    async getData(release) { calls.push(release); return this.data },
    dispose() { this.data = undefined; this.location = 'none' },
  }
}

describe('Stage CPU output transfer', async () => {
  const { collectOutputPackets } = await import('../src/inference/threeStage/outputPackets.ts')
  const { transferList } = await import('../src/inference/threeStage/tensors.ts')

  it('transfers independent full buffers after tensor disposal and keeps exact bytes', async () => {
    const patterns = new Uint32Array([0x80000000, 0x7fc00bad, 0x7f800000])
    const logits = tensor(new Float32Array(patterns.buffer), { type: 'float32' })
    const state = tensor(new BigInt64Array([0n, -16n]), { type: 'int64' })
    const outputs = { logits, state }
    const before = Object.fromEntries(Object.entries(outputs).map(([name, value]) =>
      [name, new Uint8Array(value.data.buffer, value.data.byteOffset, value.data.byteLength).slice()]))
    const { packets, diagnostics } = await collectOutputPackets(outputs, Object.keys(outputs), {}, heap)
    assert.equal(packets.logits.buffer, logits.data.buffer)
    assert.equal(packets.state.buffer, state.data.buffer)
    for (const value of Object.values(outputs)) {
      assert.deepEqual(value.calls, [true])
      value.dispose()
    }
    const result = structuredClone(packets, { transfer: transferList(packets) })
    for (const [name, packet] of Object.entries(result)) {
      assert.deepEqual(new Uint8Array(packet.buffer), before[name])
      assert.equal(packets[name].buffer.byteLength, 0)
    }
    assert.deepEqual(diagnostics, {
      count: 2, bytes: 28, transferBytes: 28, copyCount: 0, copiedBytes: 0, avoidedCopyBytes: 28, directOutputs: 2, transferMode: 'direct',
    })
  })

  it('copies heap, feed aliases, inter-output aliases, shared, partial, resizable and empty views', async () => {
    const shared = new Uint8Array(new SharedArrayBuffer(2)).fill(4)
    const overlap = Uint8Array.of(1, 2, 3, 4)
    const feed = Uint8Array.of(9)
    const outputs = {
      own: tensor(Uint8Array.of(5)),
      wasm: tensor(new Uint8Array(heap).fill(1)),
      shared: tensor(shared),
      alias: tensor(overlap),
      aliasOfView: tensor(overlap.subarray(1, 3)),
      feed: tensor(feed),
      offset: tensor(Uint8Array.of(10, 11, 12).subarray(1)),
      resizable: tensor(new Uint8Array(new ArrayBuffer(3, { maxByteLength: 6 })).fill(7)),
      empty: tensor(new Uint8Array()),
    }
    const { packets, diagnostics } = await collectOutputPackets(outputs, Object.keys(outputs), { input: tensor(feed) }, heap)
    assert.equal(diagnostics.transferMode, 'mixed')
    assert.equal(diagnostics.avoidedCopyBytes, 1)
    assert.equal(diagnostics.copiedBytes, diagnostics.bytes - 1)
    for (const [name, value] of Object.entries(outputs)) {
      assert.equal(packets[name].buffer === value.data.buffer, name === 'own', name)
      assert.deepEqual(new Uint8Array(packets[name].buffer), Uint8Array.from(value.data), name)
    }
    assert.equal(transferList(packets).length, Object.keys(outputs).length)
  })

  it('keeps legacy download behavior for unexpected locations or an unobserved heap', async () => {
    for (const [location, wasm] of [['gpu-buffer', heap], ['cpu-pinned', heap], ['cpu', undefined]]) {
      const output = tensor(Uint8Array.of(3), { location })
      const { packets, diagnostics } = await collectOutputPackets({ output }, ['output'], {}, wasm)
      assert.deepEqual(output.calls, [undefined])
      assert.notEqual(packets.output.buffer, output.data.buffer)
      assert.deepEqual(new Uint8Array(packets.output.buffer), Uint8Array.of(3))
      assert.equal(diagnostics.transferMode, 'copy')
    }
  })

  it('rejects invalid and detached output and propagates download failure', async () => {
    const detached = Uint8Array.of(42)
    structuredClone(detached.buffer, { transfer: [detached.buffer] })
    for (const data of [['non-numeric'], detached, Uint8Array.of(5)]) {
      const output = tensor(data, { dims: [2] })
      await assert.rejects(collectOutputPackets({ output }, ['output'], {}, heap))
    }
    const output = tensor(Uint8Array.of(6), { location: 'gpu-buffer' })
    output.getData = async () => { throw new Error('read failed') }
    await assert.rejects(collectOutputPackets({ output }, ['output'], {}, heap), /read failed/)
  })
})
