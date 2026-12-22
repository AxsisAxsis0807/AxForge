const assert = require('node:assert/strict')
const { test } = require('node:test')

const pending = () => Promise.withResolvers()

for (const outcome of ['completed', 'timeout', 'rejected', 'lost', 'gpu-error', 'sync-error', 'destroy-error']) {
  test('GPU Queue Drain: ' + outcome, async t => {
    const { drainAndDestroyGpu } = await import('../src/inference/threeStage/gpuQueueDrain.ts')
    const { ResourceScope } = await import('../src/inference/threeStage/resourceScope.ts')
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const work = pending()
    const lost = pending()
    const calls = []
    const events = []
    const device = {
      lost: lost.promise,
      queue: { onSubmittedWorkDone() {
        calls.push('drain')
        if (outcome === 'sync-error') throw new Error('sync-error')
        return work.promise
      } },
      destroy() {
        calls.push('destroy')
        if (outcome === 'destroy-error') throw new Error('destroy-error')
        lost.resolve({ reason: 'destroyed', message: 'intentional' })
      },
    }
    const trace = { currentGpuBytes: () => 123, currentWasmBytes: () => 456 }
    const report = (phase, values) => events.push({ phase, values })
    const scope = new ResourceScope()
    scope.own(device, 'GPUDevice', () => drainAndDestroyGpu(device, trace, report, () => {
      if (outcome === 'gpu-error') throw new Error('gpu-error')
    }))
    scope.own({}, 'session', () => calls.push('release'))
    const closing = scope.close()
    await new Promise(setImmediate)
    assert.deepEqual(calls, ['release', 'drain', ...(outcome === 'sync-error' ? ['destroy'] : [])])
    if (outcome === 'timeout') {
      t.mock.timers.tick(9999)
      await Promise.resolve()
      assert.equal(calls.includes('destroy'), false)
      t.mock.timers.tick(1)
    } else if (outcome === 'lost') {
      lost.resolve({ reason: 'unknown', message: 'lost' })
      work.resolve()
    } else if (outcome === 'rejected') {
      work.reject(new Error('rejected'))
    } else {
      work.resolve()
    }
    const result = await closing
    assert.deepEqual(calls, ['release', 'drain', 'destroy'])
    const drained = outcome === 'completed' || outcome === 'destroy-error'
    assert.equal(events[0].phase, 'GPU Queue Drain 開始')
    assert.equal(events[1].phase, drained ? 'GPU Queue Drain 完了' : 'GPU Queue Drain 失敗')
    assert.equal(events[1].values.completed, drained)
    if (drained) assert.equal(events[1].values.physicalRelease, '未確認')
    assert.equal(events.at(-1).phase, outcome === 'destroy-error' ? 'GPU デバイス破棄要求失敗' : 'GPU デバイス破棄要求完了')
    assert.equal(result[1].outcome, outcome === 'completed' ? 'confirmed' : 'failed')
    if (outcome !== 'completed') assert.match(result[1].error, new RegExp(outcome))
  })
}
