const assert = require('node:assert/strict')

async function main() {
  const { observeGpu } = await import('../src/inference/gpuTrace.ts')
  const { createInitializationTrace } = await import('../src/inference/initializationTrace.ts')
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
    createCommandEncoder() { throw new Error('unused') },
  })
  const failures = []
  const stop = observeGpu(device, trace, {
    beforeCreate(next, live) { if (next + live > 80) throw new Error('budget') },
    onFailure(error) { failures.push(error.message) },
  })
  const buffer = device.createBuffer({ size: 64, usage: 0 })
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
  stop()
  console.log('PASS: GPU capacity rejected before native allocations, request peak, repeated destroy accounting, upload bytes, OOM and Device Lost')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
