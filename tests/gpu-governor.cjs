const assert = require('node:assert/strict')

async function main() {
  const { observeGpu } = await import('../src/inference/gpuTrace.ts')
  const { createInitializationTrace } = await import('../src/inference/initializationTrace.ts')
  const { checkStorageBufferCacheMode, storageBufferCacheModes } = await import('../src/inference/threeStage/storageCache.ts')
  assert.equal(checkStorageBufferCacheMode(undefined, true), undefined)
  for (const mode of storageBufferCacheModes) assert.equal(checkStorageBufferCacheMode(mode), mode)
  assert.throws(() => checkStorageBufferCacheMode('disabled', true), /小型診断専用/)
  assert.throws(() => checkStorageBufferCacheMode('unknown'), /不正/)
  let snapshot
  const trace = createInitializationTrace(value => { snapshot = structuredClone(value) })
  let nativeCreates = 0
  let nativeDestroys = 0
  let lose
  globalThis.GPUBufferUsage = { COPY_SRC: 4 }
  globalThis.GPUOutOfMemoryError = class extends Error {}
  const device = Object.assign(new EventTarget(), {
    limits: { maxBufferSize: 128 },
    lost: new Promise(resolve => { lose = resolve }),
    queue: { submit() {}, writeBuffer() {} },
    createBuffer({ size }) { nativeCreates++; return { size, destroy() { nativeDestroys++ } } },
    createBindGroup({ fail } = {}) { if (fail) throw new Error('invalid group'); return {} },
    createCommandEncoder() { return { copyBufferToBuffer() {}, finish() { return {} } } },
  })
  const failures = []
  const stop = observeGpu(device, trace, {
    beforeCreate(next, live) { if (next + live > 80) throw new Error('budget') },
    onFailure(error) { failures.push(error.message) },
  })
  const buffer = device.createBuffer({ size: 64, usage: 0 })
  device.createBindGroup()
  assert.throws(() => device.createBindGroup({ fail: true }), /invalid group/)
  device.queue.submit([device.createCommandEncoder().finish()])
  device.queue.submit(new Set())
  assert.throws(() => device.createBuffer({ size: 32, usage: 0 }), /budget/)
  assert.throws(() => device.createBuffer({ size: 129, usage: 0 }), /maxBufferSize/)
  assert.equal(nativeCreates, 1)
  device.queue.writeBuffer(buffer, 0, new Uint16Array(8), 2, 3)
  buffer.destroy()
  buffer.destroy()
  assert.equal(nativeDestroys, 2)
  const next = device.createBuffer({ size: 72, usage: 0 })
  next.destroy()
  device.dispatchEvent(Object.assign(new Event('uncapturederror'), { error: new GPUOutOfMemoryError('simulated') }))
  lose({ reason: 'unknown', message: 'simulated' })
  await Promise.resolve()
  trace.flush()
  assert.deepEqual(failures, ['GPUBuffer 要求が maxBufferSize を超えます。', 'WebGPU Out of Memory: simulated', 'WebGPU Device Lost: simulated'])
  assert.equal(snapshot.gpu.peakBytesWithoutObservedDestroy, 72)
  assert.equal(snapshot.gpu.bytesWithoutObservedDestroy, 0)
  assert.equal(snapshot.gpu.queueWriteBytes, 6)
  assert.equal(snapshot.gpu.bindGroupsCreated, 1)
  assert.equal(snapshot.gpu.commandEncodersCreated, 1)
  assert.equal(snapshot.gpu.commandBuffersFinished, 1)
  assert.equal(snapshot.gpu.queueSubmissions, 2)
  assert.equal(snapshot.gpu.buffersCreated, 2)
  assert.equal(snapshot.gpu.buffersDestroyed, 2)
  assert.equal(snapshot.gpu.bufferBytesCreated, 136)
  assert.equal(snapshot.gpu.bufferBytesDestroyed, 136)
  stop()
  console.log('PASS: GPU capacity rejected before native allocations, request peak, repeated destroy accounting, upload bytes, OOM and Device Lost')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
