// Core tests use the pinned ORT Web WASM runtime, not onnxruntime-node.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { Worker } = require('node:worker_threads')
const { registerHooks } = require('node:module')
const { fileURLToPath } = require('node:url')
// Node 24 strips type-only syntax; resolve Vite-style extensionless imports.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const candidate = new URL(specifier + '.ts', context.parentURL)
      if (fs.existsSync(fileURLToPath(candidate))) return next(candidate.href, context)
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (url.endsWith('/identityData.json') || url.endsWith('/qwenRecipe.json')) return {format:'module',source:'export default '+fs.readFileSync(fileURLToPath(url),'utf8'),shortCircuit:true}
    return next(url, context)
  },
})
const fixture = require('../src/inference/threeStage/fixture.json')
function run(graph, inputs, transfer = [], fetches, weightData = fixture.weights) {
  // Worker is stopped after result, prior to the next stage.
  const worker = new Worker(`
    const {parentPort}=require('node:worker_threads');
    parentPort.once('message', async ({graph,weights,inputs,resolveOrt,fetches})=>{
      const ort=require(resolveOrt);
      ort.env.wasm.numThreads=1;
      const s=await ort.InferenceSession.create(Uint8Array.from(Buffer.from(graph,'base64')), {
        executionProviders:['wasm'],externalData:[{path:'weights.bin',data:Uint8Array.from(Buffer.from(weights,'base64'))}],
        extra:{'optimization.disable_specified_optimizers':'ConstantFolding'}
      });
      const feeds=Object.fromEntries(Object.entries(inputs).map(([n,p])=>[n,new ort.Tensor(p.type,new Float32Array(p.buffer),p.dims)]));
      const outputs=fetches ? await s.run(feeds, fetches) : await s.run(feeds);
      const result=Object.fromEntries(Object.entries(outputs).map(([n,p])=>[n,{type:p.type,dims:p.dims,buffer:Float32Array.from(p.data).buffer}]));
      for(const t of [...Object.values(feeds),...Object.values(outputs)])t.dispose();
      await s.release();
      parentPort.postMessage(result,Object.values(result).map(p=>p.buffer));
    })
  `,{eval:true})
  return new Promise((resolve,reject)=>{
    worker.once('error',reject)
    worker.once('message',resolve)
    worker.once('exit',code=>{if(code!==0)reject(new Error('Worker exited '+code))})
    worker.postMessage({graph,weights:weightData,inputs,fetches,resolveOrt:require.resolve('onnxruntime-web')},transfer)
  }).finally(()=>worker.terminate())
}

async function compareOutputHead() {
  const sample = require('./head-fixture.json')
  const { splitOutputHead } = await import('../src/inference/threeStage/outputHead.ts')
  const { graphFields, graphIntegrity } = await import('../src/inference/threeStage/integrity.ts')
  const { sequential } = await import('../src/inference/threeStage/sequential.ts')
  const { float32 } = await import('../src/inference/threeStage/tensors.ts')
  const bytes = value => Uint8Array.from(Buffer.from(value, 'base64'))
  const full = bytes(sample.full)
  const oldTail = bytes(sample.before[2].graph)
  const split = await splitOutputHead(full, oldTail, sample.before[2], '/model/layers.31/')
  const layouts = [sample.before, [...sample.before.slice(0, 2), ...split.map(({ part, graph }) =>
    ({ ...part, graph: Buffer.from(graph).toString('base64') }))]]
  const audit = graphIntegrity(full, layouts[1], sample.originalOutputs)
  for (const [index, part] of layouts[1].entries()) {
    const expected = sample.after[index]
    for (const key of ['stage', 'node_start', 'node_count', 'inputs', 'outputs', 'external_reference_bytes',
      'max_external_tensor_bytes', 'external_locations']) assert.deepEqual(part[key], expected[key], key)
    const actualGraph = bytes(part.graph)
    const expectedGraph = bytes(expected.graph)
    for (const tag of [1, 5, 11, 12, 13]) assert.deepEqual(graphFields(actualGraph, tag), graphFields(expectedGraph, tag))
    audit.part(actualGraph, part)
  }
  assert.deepEqual(audit.finish(), {nodes: 6, originalOutputs: 3})
  const pack = values => float32(values, [1, 4])
  const input = (state, token) => ({ x: pack([token, 2, 3, 4]),
    kv: state?.present_kv ?? pack([0, 0, 0, 0]), linear: state?.present_linear ?? pack([1, 1, 1, 1]) })
  const execute = (graph, feeds, transfer) => run(graph, feeds, transfer, undefined, sample.weights)
  let states = []
  for (let token = 1; token <= 2; token++) {
    const reference = await execute(sample.full, input(states[0], token), [])
    const results = [reference]
    for (const [index, layout] of layouts.entries()) {
      const order = []
      const result = await sequential(layout, input(states[index + 1], token), async (step, feeds, transfer) => {
        order.push(step.stage)
        return execute(step.graph, feeds, transfer)
      })
      assert.deepEqual(order, index === 0 ? [1, 2, 3] : [1, 2, 3, 4])
      for (const name of sample.originalOutputs) {
        assert.equal(result[name].type, reference[name].type)
        assert.deepEqual(result[name].dims, reference[name].dims)
        const values = new Float32Array(result[name].buffer)
        assert(values.every(Number.isFinite))
        assert.deepEqual(values, new Float32Array(reference[name].buffer))
      }
      const argmax = packet => new Float32Array(packet.buffer).reduce((best, value, i, values) => value > values[best] ? i : best, 0)
      assert.equal(argmax(result.logits), argmax(reference.logits))
      results.push(result)
    }
    states = results
  }
  let committed
  await assert.rejects(async () => {
    committed = await sequential(layouts[1], input(undefined, 1), (step, feeds, transfer) => {
      if (step.stage === 4) throw new DOMException('Head stopped', 'AbortError')
      return execute(step.graph, feeds, transfer)
    })
  }, /Head stopped/)
  assert.equal(committed, undefined)
  await assert.rejects(splitOutputHead(full, oldTail, sample.before[2], '/absent/'), /分離境界/)
  console.log('PASS: TypeScript/Python Head partition parity, two-step ORT logits/tokens/KV/Linear state, no commit on Head abort')
}

async function comparePrefill() {
  const ort = require('onnxruntime-web')
  const { inferenceWindows } = await import('../src/inference/threeStage/prefill.ts')
  // Opset 13: Concat(kv, chunk), ReduceSum(chunk), Add(linear, sum), Identity(updated).
  const graph = Buffer.from('CAk6tAIKKQoCa3YKBWNodW5rEgdwcmVzZW50IgZDb25jYXQqCwoEYXhpcxgAoAECCigKBWNodW5rEgNzdW0iCVJlZHVjZVN1bSoPCghrZWVwZGltcxgBoAECChsKBmxpbmVhcgoDc3VtEgd1cGRhdGVkIgNBZGQKGgoHdXBkYXRlZBIFbG9naXQiCElkZW50aXR5EhVzdGF0ZWZ1bC1wcmVmaWxsLXRlc3RaFAoCa3YSDgoMCAESCAoGEgRwYXN0WhkKBWNodW5rEhAKDggBEgoKCBIGbGVuZ3RoWhQKBmxpbmVhchIKCggIARIECgIIAWIaCgdwcmVzZW50Eg8KDQgBEgkKBxIFdG90YWxiFQoHdXBkYXRlZBIKCggIARIECgIIAWITCgVsb2dpdBIKCggIARIECgIIAUIECgAQDQ==', 'base64')
  const prompt = Float32Array.from({ length: 259 }, (_, index) => index + 1)
  ort.env.wasm.numThreads = 1
  const session = await ort.InferenceSession.create(Uint8Array.from(graph), { executionProviders: ['wasm'] })
  try {
    for (const size of [undefined, 64, 128, 256]) {
      let present = new Float32Array(0)
      let updated = Float32Array.of(0)
      let logit
      const started = performance.now()
      for (const { past, total, sequence } of inferenceWindows(prompt.length, 1, size)) {
        const feeds = { kv: new ort.Tensor('float32', present, [past]),
          chunk: new ort.Tensor('float32', prompt.subarray(past, total), [sequence]),
          linear: new ort.Tensor('float32', updated, [1]) }
        const output = await session.run(feeds)
        try {
          present = Float32Array.from(output.present.data)
          updated = Float32Array.from(output.updated.data)
          logit = output.logit.data[0]
        } finally {
          for (const tensor of [...Object.values(feeds), ...Object.values(output)]) tensor.dispose()
        }
      }
      assert.deepEqual(present, prompt)
      assert.deepEqual(updated, Float32Array.of(33670))
      assert.equal(logit, 33670)
      console.log(`PASS: small ONNX WASM stateful prefill size=${size ?? 'whole'}, ${(performance.now() - started).toFixed(2)} ms`)
    }
  } finally {
    await session.release()
  }
}

async function main() {
  await compareOutputHead()
  await comparePrefill()
  const { sequential, halfToNumber } = await import('../src/inference/threeStage/sequential.ts')
  const { float32, transferList } = await import('../src/inference/threeStage/tensors.ts')
  const { reconstruct, plan } = await import('../src/inference/threeStage/recipe.ts')
  assert.equal(halfToNumber(0x3c00),1)
  assert.equal(halfToNumber(0xc000),-2)
  assert.equal(halfToNumber(0x0001),2**-24)
  assert.equal(halfToNumber(0x7c00),Infinity)
  assert.ok(Number.isNaN(halfToNumber(0x7e00)))
  const original = () => ({x:float32([0,1,2,3],[4]),state:float32([1,1,1,1],[4])})
  const ref=original()
  const expected=await run(fixture.full,ref,transferList(ref))
  const selectedInputs = original()
  const selected = await run(fixture.full, selectedInputs, transferList(selectedInputs), ['y'])
  assert.deepEqual(Object.keys(selected), ['y'])
  assert.deepEqual(selected.y, expected.y)
  const called=[]
  const measurements=[]
  const output=await sequential(fixture.stages,original(),async(step,inputs,transfer)=>{
    called.push(step.stage)
    return run(fixture.stages[step.stage-1].graph,inputs,transfer)
  }, measurement => measurements.push(measurement))
  assert.deepEqual(called,[1,2,3])
  assert.deepEqual(measurements.map(m=>m.stage),[1,2,3])
  for(const m of measurements) {
    assert.ok(m.feedBytes > 0 && m.outputBytes > 0)
    assert.ok(m.transferBytes >= 0 && m.transferBytes <= m.feedBytes)
    assert.ok(m.retainedBytes >= 0)
  }
  assert.equal(measurements[0].feedBytes,32)
  assert.deepEqual([...new Float32Array(output.y.buffer)],[8,11,14,17])
  for(const name of ['s1','y'])assert.deepEqual(new Uint8Array(output[name].buffer),new Uint8Array(expected[name].buffer))
  // A second step receives the prior step's original state output, rather
  // than silently starting over with the original state.
  const continuation = state => ({x:float32([1,1,1,1],[4]),state})
  const copyState = p => ({...p,dims:[...p.dims],buffer:p.buffer.slice(0)})
  const secondRefInput=continuation(copyState(expected.s1))
  const secondRef=await run(fixture.full,secondRefInput,transferList(secondRefInput))
  const second=await sequential(fixture.stages,continuation(output.s1),async(step,feeds,transfer)=>
    run(fixture.stages[step.stage-1].graph,feeds,transfer))
  for(const name of ['s1','y'])assert.deepEqual(new Uint8Array(second[name].buffer),new Uint8Array(secondRef[name].buffer))
  // Final-token pruning must preserve the prediction and consume the input map.
  const prunedInput=original()
  const pruned=await sequential(fixture.stages,prunedInput,async(step,feeds,transfer)=>
    run(fixture.stages[step.stage-1].graph,feeds,transfer),undefined,name=>name==='y')
  assert.deepEqual(Object.keys(prunedInput),[])
  assert.deepEqual(Object.keys(pruned),['y'])
  assert.deepEqual(new Uint8Array(pruned.y.buffer),new Uint8Array(expected.y.buffer))
  const omitted=await sequential(fixture.stages,original(),async(step,feeds,transfer)=>{
    const packets=await run(fixture.stages[step.stage-1].graph,feeds,transfer)
    // s1 is needed by stage 2, so it must still be returned by stage 1.
    // No fixture output can be omitted before its last consumer.
    return packets
  },undefined,name=>name==='y',true)
  assert.deepEqual(new Uint8Array(omitted.y.buffer),new Uint8Array(expected.y.buffer))
  assert.deepEqual(Object.keys(omitted),['y'])
  const terminal = [{stage:1,inputs:[],outputs:[{name:'y',elem_type:1,shape:[1],original_output:true},{name:'state',elem_type:1,shape:[1],original_output:true}]}]
  const terminalResult=await sequential(terminal,{},async()=>({y:float32([7],[1])}),undefined,name=>name==='y',true)
  assert.deepEqual(Object.keys(terminalResult),['y'])
  await assert.rejects(sequential(terminal,{},async()=>({}),undefined,name=>name==='y',true),/出力の個数/)
  let later=0
  await assert.rejects(sequential(fixture.stages,original(),async(step)=>{
    later++;throw new Error('injected failure')
  }),/injected failure/)
  assert.equal(later,1)
  await assert.rejects(sequential(fixture.stages,{x:float32([0,1,2,3],[4])},async()=>{}),/入力がありません/)
  console.log('PASS: pinned ORT Web WASM sequential worker sessions, exact outputs, state routing, failure and FP16 conversion')
  if(process.env.QWEN_GRAPH) {
    const source=Uint8Array.from(fs.readFileSync(process.env.QWEN_GRAPH))
    for(const stage of plan.stages) {
      const graph=await reconstruct(source,stage)
      assert.equal(graph.length,stage.graph_bytes)
    }
    source[0]^=1
    await assert.rejects(reconstruct(source,plan.stages[0]),/SHA-256/)
    console.log('PASS: three actual pinned graph hashes, modified source rejection')
  }
}
main().catch(e=>{console.error(e);process.exitCode=1})
