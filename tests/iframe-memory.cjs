const assert = require('node:assert/strict')
const { registerHooks } = require('node:module')
const { existsSync, readFileSync } = require('node:fs')
const { fileURLToPath } = require('node:url')

registerHooks({
  load(url, context, next) {
    if (url.endsWith('/src/inference/protocol.ts')) {
      return { format: 'module-typescript', source: readFileSync(fileURLToPath(url), 'utf8')
        .replaceAll('import.meta.env.', 'process.env.'), shortCircuit: true }
    }
    if (url.endsWith('/identityData.json') || url.endsWith('/qwenRecipe.json') || url.endsWith('/fixture.json')) {
      return { format: 'module', source: 'export default ' + readFileSync(fileURLToPath(url), 'utf8'), shortCircuit: true }
    }
    return next(url, context)
  },
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const path = new URL(specifier + '.ts', context.parentURL)
      if (existsSync(fileURLToPath(path))) return next(path.href, context)
    }
    return next(specifier, context)
  },
})

async function checkInterruptedCheckpoint() {
  const { readIframeCheckpoint, readInterruptedIframeCheckpoint, saveIframeCheckpoint } =
    await import('../src/inference/threeStage/iframeJournal.ts')
  const entries = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
  } })
  try {
    const previous = { build: 'old', operation: '2', started: 1, outcome: 'running', checkpoints: [
      { phase: '実 4B トークン計算完了', values: { token: 1, id: 8, contextTokens: 14 } },
    ] }
    const next = { build: 'new', operation: 'connect', started: 2, outcome: 'running', checkpoints: [] }
    assert.equal(saveIframeCheckpoint(previous), true)
    assert.equal(saveIframeCheckpoint(previous), true)
    assert.equal(readInterruptedIframeCheckpoint(), undefined)
    assert.equal(saveIframeCheckpoint(next), true)
    assert.deepEqual(readIframeCheckpoint(), next)
    assert.deepEqual(readInterruptedIframeCheckpoint(), previous)
    assert.equal(saveIframeCheckpoint({ ...next, outcome: 'passed' }), true)
    assert.equal(saveIframeCheckpoint({ ...next, started: 3 }), true)
    assert.deepEqual(readInterruptedIframeCheckpoint(), previous)
    globalThis.localStorage.setItem = () => { throw new Error('quota') }
    assert.equal(saveIframeCheckpoint({ ...next, started: 4 }), false)
    assert.equal(readIframeCheckpoint().started, 3)
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  }
}

async function main() {
  await checkInterruptedCheckpoint()
  const {
    MemoryBudget,
    bufferBytes,
    memoryBytes,
    modelBudgetBytes,
    modelReserveBytes,
    nextInitializerScratchHighWater,
    resetInitializerScratchHighWater,
    runtimeGpuBudgetParts,
    streamWeights,
  } = await import('../src/inference/threeStage/memoryBudget.ts')
  const { drainAndDestroyGpu } = await import('../src/inference/threeStage/gpuQueueDrain.ts')
  const { packedPosition, weightPlan } = await import('../src/inference/threeStage/weightRanges.ts')
  const { default: fixture } = await import('../src/inference/threeStage/fixture.json')
  const { graphIntegrity, checkedModelTensors } = await import('../src/inference/threeStage/integrity.ts')
  const { checkTrialPrefix, checkTrialStart, deploymentSites, fixedTrialPrompt, stageEndpoints } = await import('../src/inference/threeStage/trial.ts')
  const full = Buffer.from(fixture.full, 'base64')
  const outputNames = fixture.stages.flatMap(stage => stage.outputs.filter(spec => spec.original_output).map(spec => spec.name))
  const inspect = graphIntegrity(full, fixture.stages, outputNames)
  for (const stage of fixture.stages) inspect.part(Buffer.from(stage.graph, 'base64'), stage)
  assert.equal(inspect.finish().nodes, fixture.stages.reduce((total, stage) => total + stage.node_count, 0))
  const changed = Buffer.from(fixture.stages[0].graph, 'base64')
  const operator = changed.indexOf('Add')
  assert.ok(operator >= 0)
  changed[operator] = 83
  assert.throws(() => graphIntegrity(full, fixture.stages, outputNames).part(changed, fixture.stages[0]), /演算または接続/)
  const incomplete = graphIntegrity(full, fixture.stages, outputNames)
  assert.throws(() => incomplete.finish(), /不足/)
  assert.throws(() => checkedModelTensors({ x: { type: 'float32', dims: [2], buffer: new ArrayBuffer(8) } },
    [{ name: 'x', elem_type: 1, shape: ['sequence_length'] }], 1, 1), /shape/)
  const { checkDiagnosticContext } = await import('../src/inference/threeStage/prefill.ts')
  assert.doesNotThrow(() => checkDiagnosticContext(128, 16))
  assert.throws(() => checkDiagnosticContext(129, 1), /診断範囲/)
  for (const bits of [0x7e00, 0x7c00, 0xfc00]) {
    assert.throws(() => checkedModelTensors({ x: { type: 'float16', dims: [1], buffer: Uint16Array.of(bits).buffer } },
      [{ name: 'x', elem_type: 10, shape: [1] }], 1, 1, true), /NaN または Infinity/)
  }
  const bias = '/model/gqa_attention_bias/Expand/output_0'
  const biasSpec = [{ name: bias, elem_type: 10, shape: [1, 1, 2, 2] }]
  const biasPacket = bits => ({ [bias]: { type: 'float16', dims: [1, 1, 2, 2], buffer: Uint16Array.from(bits).buffer } })
  assert.doesNotThrow(() => checkedModelTensors(biasPacket([0, 0xfc00, 0, 0]), biasSpec, 2, 2, true))
  assert.throws(() => checkedModelTensors(biasPacket([0xfc00, 0, 0, 0]), biasSpec, 2, 2, true), /Infinity/)
  assert.throws(() => checkTrialStart(2, fixedTrialPrompt), /直前/)
  assert.doesNotThrow(() => checkTrialStart(2, fixedTrialPrompt, [8]))
  assert.throws(() => checkTrialStart(1, 'long prompt'), /固定入力/)
  assert.throws(() => checkTrialPrefix([9, 11], [8]), /先頭/)
  const parent = new URL('https://owner.github.io/AxForge/')
  assert.equal(deploymentSites(parent, ['https://a.github.io/', 'https://b.github.io/'].map(url => new URL(url))), 'distinct')
  assert.equal(deploymentSites(parent, [new URL('https://owner.github.io/other'), new URL('https://b.github.io/')]), 'same')
  assert.equal(deploymentSites(parent, [new URL('https://a.example.org'), new URL('https://b.example.org')]), 'unknown')
  assert.deepEqual(stageEndpoints(['a', 'b', '  ']), ['a', 'b', 'a'])
  assert.deepEqual(stageEndpoints(['a', 'b', 'c']), ['a', 'b', 'c'])
  assert.equal(deploymentSites(parent, ['a', 'b', 'c'].map(name => new URL('https://' + name + '.github.io'))), 'distinct')
  assert.equal(deploymentSites(parent, ['https://localhost:8', 'https://b.github.io', 'https://localhost:9'].map(url => new URL(url))), 'same')
  const { lifecyclePolicy, retentionAllowance } = await import('../src/inference/threeStage/lifecycle.ts')
  const MiB = 1024 * 1024

  {
    const governor = {
      limit: modelBudgetBytes,
      reserve: modelReserveBytes,
      baseHostBytes: 28_137_514,
      maxInitializerBytes: 317_849_600,
    }
    const parts = runtimeGpuBudgetParts(
      governor, 16_777_216, 367_513_600, 317_849_600, 317_849_600,
    )
    const total = memoryBytes(parts)
    const budget = new MemoryBudget(governor.limit, () => {}, governor.reserve)
    assert.equal(total, 1_048_127_530)
    assert.equal(budget.available(total), 294_049_750)

    let scratch = 0
    scratch = nextInitializerScratchHighWater(scratch, 50 * MiB, true)
    assert.equal(scratch, 50 * MiB)
    scratch = nextInitializerScratchHighWater(scratch, 300 * MiB, true)
    assert.equal(scratch, 300 * MiB)
    scratch = nextInitializerScratchHighWater(scratch, 100 * MiB, true)
    assert.equal(scratch, 300 * MiB,
      'smaller later initializer must not shrink reusable scratch accounting')
    scratch = nextInitializerScratchHighWater(scratch, 0, false)
    assert.equal(scratch, 300 * MiB,
      'non-staging GPU activity must not clear reusable scratch accounting')
    scratch = resetInitializerScratchHighWater()
    assert.equal(scratch, 0,
      'session creation completion must clear initializer scratch accounting')
    console.log('PASS: Stage 1 runtime budget uses fixed model numbers and initializer scratch high-water')
  }

  {
    const reports = []
    const trace = {
      currentGpuBytes: () => 0,
      currentWasmBytes: () => 16 * MiB,
    }
    const report = (phase, values) => {
      reports.push({ phase, values })
    }
    const pending = () => new Promise(() => {})
    const makeDevice = ({
      workDone = Promise.resolve(),
      lost = pending(),
    } = {}) => {
      let destroyed = 0
      return {
        device: {
          queue: { onSubmittedWorkDone: () => workDone },
          lost,
          destroy() { destroyed++ },
        },
        destroyed: () => destroyed,
      }
    }
    {
      const fake = makeDevice()
      await assert.doesNotReject(
        drainAndDestroyGpu(fake.device, trace, report, () => {}, 'prior budget rejection'),
      )
      assert.equal(fake.destroyed(), 1)
      assert.ok(reports.some(entry =>
        entry.phase === 'GPU Queue Drain 完了' &&
        entry.values?.priorGpuFailure === 'prior budget rejection'))
    }
    {
      const fake = makeDevice({
        workDone: pending(),
        lost: Promise.resolve({ message: 'device lost during drain' }),
      })
      await assert.rejects(
        drainAndDestroyGpu(fake.device, trace, report, () => {}),
        /WebGPU Device Lost: device lost during drain/,
      )
      assert.equal(fake.destroyed(), 1)
    }
    {
      const originalSetTimeout = globalThis.setTimeout
      const originalClearTimeout = globalThis.clearTimeout
      let requestedTimeout
      try {
        globalThis.setTimeout = (callback, milliseconds, ...args) => {
          requestedTimeout = milliseconds
          queueMicrotask(() => callback(...args))
          return 1
        }
        globalThis.clearTimeout = () => {}
        const fake = makeDevice({ workDone: pending(), lost: pending() })
        await assert.rejects(
          drainAndDestroyGpu(fake.device, trace, report, () => {}),
          /GPU Queue Drain timeout/,
        )
        assert.equal(requestedTimeout, 10_000)
        assert.equal(fake.destroyed(), 1)
      } finally {
        globalThis.setTimeout = originalSetTimeout
        globalThis.clearTimeout = originalClearTimeout
      }
    }
    console.log('PASS: GPU Queue Drain preserves prior budget failures, detects new device loss and enforces the 10s timeout')
  }
  for (const profile of ['Ultra Low Memory', 'Balanced', 'Performance']) {
    assert.equal(lifecyclePolicy(profile, 'A').maxRetainedStages, 0)
    assert.equal(lifecyclePolicy(profile, 'B').releaseWorkerAfterStage, true)
  }
  assert.equal(lifecyclePolicy('Retained Stages', 'A').maxRetainedStages, 1)
  assert.equal(retentionAllowance(1280 * MiB, 900 * MiB, 384290816), 380 * MiB)
  assert.equal(retentionAllowance(1280 * MiB, 970 * MiB, 384290816), 0)
  assert.equal(retentionAllowance(1280 * MiB, 774609408, 774609408), 0)
  console.log('PASS: graph operations/initializers/boundaries, corrupt node rejection, symbolic shape, sites and staged token prerequisites')
  const { PipelineCache, pipelineKey } = await import('../src/inference/threeStage/pipelineCache.ts')
  const pipeline = new PipelineCache(4)
  const key = pipelineKey('revision', 'graph', 'JSPI', 'A', 1)
  const planBytes = { ranges: [], initializerRanges: [], bytes: 0, largestRead: 0 }
  const prepared = Uint8Array.of(1, 2, 3, 4).buffer
  pipeline.remember(key, { graph: prepared, weights: planBytes }, 1000)
  structuredClone(prepared, { transfer: [prepared] })
  const outbound = pipeline.read(key).graph
  assert.deepEqual(Array.from(new Uint8Array(outbound)), [1, 2, 3, 4])
  structuredClone(outbound, { transfer: [outbound] })
  for (const alternate of [
    pipelineKey('new-revision', 'graph', 'JSPI', 'A', 1),
    pipelineKey('revision', 'new-graph', 'JSPI', 'A', 1),
    pipelineKey('revision', 'graph', 'Asyncify', 'A', 1),
    pipelineKey('revision', 'graph', 'JSPI', 'B', 1),
    pipelineKey('revision', 'graph', 'JSPI', 'A', 2),
  ]) assert.equal(pipeline.read(alternate), undefined)
  pipeline.remember('overflow', { graph: new ArrayBuffer(1), weights: planBytes }, 1000)
  assert.equal(pipeline.read('overflow'), undefined)
  assert.equal(pipeline.read(key).graph.byteLength, 4)
  pipeline.clear()
  assert.equal(pipeline.read(key), undefined)
  let clock = 0
  const timer = require('node:test').mock.method(performance, 'now', () => (clock += 2))
  try {
    pipeline.remember(key, { graph: new ArrayBuffer(4), weights: planBytes }, 1)
    assert.equal(pipeline.read(key).evicted, false)
    assert.equal(pipeline.read(key).evicted, true)
    pipeline.remember(key, { graph: new ArrayBuffer(4), weights: planBytes }, 1)
    assert.equal(pipeline.read(key), undefined, 'slower prepared graphs remain bypassed until the next trial')
  } finally {
    timer.mock.restore()
    pipeline.clear()
  }
  const graph = Buffer.from(fixture.stages[0].graph, 'base64')
  const { ranges, bytes } = weightPlan(graph, ['weights.bin'])
  assert.ok(bytes > 0)
  assert.throws(() => weightPlan(graph, ['wrong.bin']), /範囲が不正/)
  assert.throws(() => packedPosition(ranges, 'weights.bin', ranges[0].offset + ranges[0].length, 1), /範囲外/)
  const { openDirectWeights } = await import('../src/inference/threeStage/stagedWeights.ts')
  const exact = weightPlan(graph, ['weights.bin'])
  const source = new File([Buffer.from(fixture.weights, 'base64')], 'weights.bin')
  const direct = openDirectWeights([source], ['weights.bin'], exact.initializerRanges, exact.largestRead, () => {})
  const guarded = direct.externalData[0].data
  const { offset, length } = exact.initializerRanges[0]
  assert.equal(guarded.slice(offset, offset + length).size, length)
  assert.throws(() => guarded.slice(offset + 1, offset + length), /テンソル範囲/)
  await assert.rejects(guarded.arrayBuffer(), /全量展開/)
  for (const method of ['bytes', 'text', 'stream']) assert.throws(() => guarded[method](), /slice/)
  direct.close()
  assert.equal(direct.externalData.length, 0)
  console.log('PASS: guarded Blob rejects unsupported access and unlisted tensor offsets')
  const { ResourceScope } = await import('../src/inference/threeStage/resourceScope.ts')
  const { partitionLoad, preflightModel } = await import('../src/inference/threeStage/partitionLoad.ts')
  const { uniqueWeightBytes } = await import('../src/inference/threeStage/weightRanges.ts')
  const shared = new ArrayBuffer(4)
  const scratch = new ArrayBuffer(3)
  const live = new Set([shared, scratch])
  const released = []
  const scope = new ResourceScope()
  scope.own(scratch, 'scratch', () => { live.delete(scratch); released.push('scratch') })
  scope.own(scratch, 'alias', () => { throw new Error('duplicate release') })
  const guardedBudget = new MemoryBudget(10, () => {}, 2)
  assert.equal(bufferBytes([shared, shared]), 4)
  assert.throws(() => guardedBudget.check('test', { live: bufferBytes(live), next: 2 }, 'test'), /予算/)
  await scope.release(scratch)
  await scope.release(scratch)
  assert.equal(guardedBudget.check('test', { live: bufferBytes(live), next: 2 }, 'test'), 6)
  assert.deepEqual(released, ['scratch'])
  assert.equal(live.has(shared), true)
  assert.throws(() => scope.own(scratch, 'stale', () => {}), /再登録/)
  scope.own({}, 'device', () => released.push('device'))
  scope.own({}, 'failed tensor', () => { throw new Error('mock failure') })
  assert.deepEqual((await scope.close()).map(item => item.outcome), ['failed', 'confirmed'])
  assert.deepEqual(await scope.close(), [])
  assert.equal(released.at(-1), 'device')
  for (const backend of ['JSPI', 'Asyncify']) {
    const managed = new MemoryBudget(2 ** 32, () => {})
    assert.doesNotThrow(() => preflightModel(managed, 128, 16, backend))
    assert.doesNotThrow(() => preflightModel(managed, 128, 16, backend, 64))
    assert.throws(() => preflightModel(new MemoryBudget(16 * 2 ** 20, () => {}), 128, 16, backend, 64), /予算/)
  }
  const partition = partitionLoad(128, 128)
  assert.deepEqual(partition.map(stage => [stage.linearAttentionLayers, stage.fullAttentionLayers]), [[9, 3], [9, 3], [6, 2]])
  assert.ok(partition[2].largestWeightReadBytes > partition[0].largestWeightReadBytes)
  assert.equal(uniqueWeightBytes([...ranges, ...ranges]), bytes)
  console.log('PASS: deduplication, explicit reserve, retry after scratch release, release order/error, same resource never released twice, fixed recipe analysis')
  const configured = new MemoryBudget(7, () => {})
  let started = false
  await assert.rejects(configured.phase('oversize', 'fixture', 8, async () => { started = true }), /予算/)
  assert.equal(started, false)
  let resume
  const active = configured.phase('first', 'fixture', 7, () => new Promise(resolve => { resume = resolve }))
  await assert.rejects(configured.phase('second', 'fixture', 0, async () => {}), /実行中/)
  resume()
  await active

  const abort = new AbortController()
  let read = 0
  let sent = 0
  let acknowledge
  const weights = Uint8Array.from(Buffer.from(fixture.weights, 'base64'))
  const transfer = streamWeights(ranges, configured.available(5), abort.signal, async (name, offset, length) => {
    assert.equal(name, 'weights.bin')
    assert.ok(length <= 2)
    read++
    return weights.slice(offset, offset + length).buffer
  }, (name, offset, buffer) => {
    sent++
    assert.equal(read, sent)
    assert.deepEqual([...new Uint8Array(buffer)], [...weights.slice(offset, offset + buffer.byteLength)])
    structuredClone(buffer, { transfer: [buffer] })
    assert.equal(buffer.byteLength, 0)
    return new Promise(resolve => { acknowledge = resolve })
  })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(read, 1)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(read, 1)
  abort.abort()
  acknowledge()
  await assert.rejects(transfer, { name: 'AbortError' })
  assert.equal(read, 1)
  const { generateTokens } = await import('../src/inference/threeStage/controller.ts')
  const { plan } = await import('../src/inference/threeStage/recipe.ts')
  const { zero, view } = await import('../src/inference/threeStage/tensors.ts')
  const { inferenceWindows } = await import('../src/inference/threeStage/prefill.ts')
  const longInput = Array.from({ length: 259 }, (_, i) => 100 + i)
  let reference
  for (const [initialIds, count, size] of [
    ...[2, 4, 8, 16].map(count => [[11, 12], count, undefined]),
    ...[undefined, 64, 128, 256].map(size => [longInput, 2, size]),
  ]) {
    const windows = [...inferenceWindows(initialIds.length, count, size)]
    assert.deepEqual(windows.filter(window => window.prefill).flatMap(window =>
      initialIds.slice(window.past, window.total)), initialIds)
    const calls = []
    const timings = []
    const gpuTokens = []
    const gpuCounts = { bindGroupsCreated: 2, commandEncodersCreated: 1, commandBuffersFinished: 1, queueSubmissions: 1,
      bufferBytesCreated: 128, bufferBytesDestroyed: 128, sessionsCreated: 1, sessionsReleased: 1 }
    let pass = -1
    const result = await generateTokens(initialIds, count, 'Asyncify', new AbortController().signal, (phase, values) => {
      if (phase === '連続生成速度') timings.push(values)
      if (phase === 'WebGPU トークン計測') gpuTokens.push(values)
    }, async (job, transfers) => {
      if (job.kind === 'embedding') {
        pass++
        const input = job.inputs.input_ids
        const sequence = input.dims[1]
        calls.push(['embedding', Array.from(view(input), Number)])
        structuredClone(null, { transfer: transfers })
        return { gpuCounts, packets: { inputs_embeds: zero({ name: 'inputs_embeds', elem_type: 1, shape: [1, sequence, 2560] }, [1, sequence, 2560]) } }
      }
      const window = windows[pass]
      const continued = window.past > 0
      const final = pass === windows.length - 1
      const sequence = window.sequence
      assert.equal(job.contextTokens, window.total)
      const part = plan.stages[job.stage - 1]
      const dims = { batch_size: 1, sequence_length: sequence, total_token_count: sequence,
        total_sequence_length: job.contextTokens, num_logits_to_keep: 1 }
      calls.push([job.stage, job.contextTokens])
      if (job.stage === 1) {
        assert.deepEqual(Array.from(view(job.inputs.position_ids), Number), Array.from({ length: 3 * sequence }, (_, i) => window.past + i % sequence)
        )
        assert.deepEqual(Array.from(view(job.inputs.attention_mask), Number), Array(window.total).fill(1))
      }
      if (continued) {
        const states = Object.entries(job.inputs).filter(([name]) => name.startsWith('past_'))
        assert.ok(states.some(([name]) => name.startsWith('past_recurrent')))
        assert.ok(states.some(([name]) => name.startsWith('past_key_values')))
        for (const [name, packet] of states) assert.equal(new Uint8Array(packet.buffer)[0], job.stage, name)
      }
      assert.equal(job.discardFinalState, final)
      structuredClone(null, { transfer: transfers })
      const packets = {}
      for (const spec of part.outputs) {
        if (final && spec.name.startsWith('present')) continue
        const packet = zero(spec, spec.shape.map(axis => typeof axis === 'number' ? axis : dims[axis]))
        if (spec.name.startsWith('present')) new Uint8Array(packet.buffer)[0] = job.stage
        if (spec.name === 'logits') new Uint16Array(packet.buffer)[job.contextTokens % 100 + 5] = 0x3c00
        packets[spec.name] = packet
      }
      return { packets, gpuCounts }
    }, undefined, size)
    const expected = windows.filter(window => window.emitsToken).map(window => window.total % 100 + 5)
    assert.deepEqual(result.generated, expected)
    assert.equal(gpuTokens.length, count)
    let cumulativeStages = 0
    gpuTokens.forEach((entry, index) => {
      const stages = windows.filter(window => window.token === index + 1).length * 4
      cumulativeStages += stages
      assert.equal(entry.token, index + 1)
      assert.equal(entry.sessionsCreated, stages)
      assert.equal(entry.sessionsReleased, stages)
      assert.equal(entry.bindGroupsCreated, stages * 2)
      assert.equal(entry.cumulativeBindGroupsCreated, cumulativeStages * 2)
      assert.equal(entry.cumulativeBufferBytesCreated, cumulativeStages * 128)
      assert.equal(entry.cumulativeBufferBytesDestroyed, cumulativeStages * 128)
    })
    if (initialIds === longInput) {
      reference ??= result.generated
      assert.deepEqual(result.generated, reference)
    }
    windows.forEach((window, index) => {
      assert.deepEqual(calls.slice(index * 4, index * 4 + 4), [
        ['embedding', window.prefill ? initialIds.slice(window.past, window.total) : [expected[window.token - 2]]],
        [1, window.total], [2, window.total], [3, window.total],
      ])
    })
    assert.equal(timings.length, 1)
    assert.equal(timings[0].tokens, count - 1)
    assert.ok(timings[0].tokensPerSecond > 0)
  }
  const interrupted = new AbortController()
  let startedJobs = 0
  await assert.rejects(generateTokens([11, 12], 1, 'Asyncify', interrupted.signal, () => {},
    async (job, transfers) => {
      startedJobs++
      assert.equal(job.kind, 'embedding')
      structuredClone(null, { transfer: transfers })
      interrupted.abort()
      return {}
    }), { name: 'AbortError' })
  assert.equal(startedJobs, 1, 'a cancelled embedding must not start a decoder')
  const { retainedWorker } = await import('../src/inference/threeStage/workerRunner.ts')
  const { buildIdentity } = await import('../src/inference/threeStage/buildIdentity.ts')
  const browserGlobals = { Worker: globalThis.Worker, window: globalThis.window }
  let instance
  let terminations = 0
  globalThis.window = globalThis
  globalThis.Worker = class {
    constructor() {
      instance = this
      queueMicrotask(() => this.onmessage({ data: { identity: buildIdentity } }))
    }
    postMessage(data) {
      if (data.job) {
        this.firstId = data.id
        queueMicrotask(() => this.onmessage({ data: { id: data.id, result: { retained: true } } }))
      }
    }
    terminate() { terminations++ }
  }
  try {
    const worker = retainedWorker(new AbortController().signal, () => {}, 'mock retained Worker')
    await worker.start({ kind: 'fixture' }, 24 * MiB, [])
    const next = { inputs: {}, governor: { limit: 64 * MiB, reserve: 0, baseHostBytes: 0, maxInitializerBytes: 0 } }
    const active = worker.run(next, [])
    await assert.rejects(worker.run(next, []), /処理中/)
    instance.onmessage({ data: { id: instance.firstId, result: { retained: true } } })
    assert.equal(terminations, 0)
    instance.onmessage({ data: { id: instance.firstId, error: 'WebGPU Device Lost during idle teardown' } })
    await assert.rejects(active, /WebGPU Device Lost/)
    await assert.rejects(worker.close(), /WebGPU Device Lost/)
    assert.equal(terminations, 1)
  } finally {
    Object.assign(globalThis, browserGlobals)
  }
  console.log('PASS: retained Worker rejects parallel runs, ignores stale successes and propagates terminal GPU loss')
  console.log('PASS: mocked 2/4/8/16 token paths preserve KV and linear state, extend positions, prune final state and measure continuation')
  console.log('PASS: ONNX range validation, packed range boundaries, preflight and exclusion, chunk shrink, ACK backpressure, detach and cancellation')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
