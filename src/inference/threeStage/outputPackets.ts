import type { Tensor } from 'onnxruntime-web/webgpu'
import { validatePacket, type Packets, type PacketType } from './tensors'

export async function collectOutputPackets(
  outputs: Readonly<Record<string, Tensor>>,
  names: readonly string[],
  feeds: Readonly<Record<string, Tensor>>,
  wasmHeap: ArrayBufferLike | undefined,
) {
  const packets: Packets = {}
  let bytes = 0
  let copiedBytes = 0
  let directOutputs = 0

  function packetFrom(name: string, data: ArrayBufferView, directBuffer?: ArrayBuffer) {
    const tensor = outputs[name]
    // Copy only the view's byte range on the conservative path.
    const buffer = directBuffer ?? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer
    packets[name] = validatePacket({ type: tensor.type as PacketType, dims: [...tensor.dims], buffer })
    bytes += buffer.byteLength
    if (directBuffer) directOutputs++
    else copiedBytes += buffer.byteLength
  }

  // The pinned, in-process WASM backend allocates a fresh typed array for each
  // numeric CPU output when none of the fetches is preallocated. This caller
  // requests CPU and passes only names (or no fetches). getData(true) returns
  // the existing view at location 'cpu'; it does not hand off ownership.
  if (wasmHeap && Object.values(outputs).every(tensor => tensor.location === 'cpu') &&
      Object.values(feeds).every(tensor => tensor.location === 'cpu')) {
    const views = new Map<string, ArrayBufferView>()
    const seen = new Set<ArrayBufferLike>([wasmHeap])
    const aliased = new Set<ArrayBufferLike>(seen)
    for (const tensor of Object.values(feeds)) {
      if (ArrayBuffer.isView(tensor.data)) {
        seen.add(tensor.data.buffer)
        aliased.add(tensor.data.buffer)
      }
    }
    // Inspect all results, including those the caller might not packetize.
    for (const [name, tensor] of Object.entries(outputs)) {
      const data = await tensor.getData(true)
      if (!ArrayBuffer.isView(data)) throw new Error('数値テンソル以外の出力は未対応です。')
      if (seen.has(data.buffer)) aliased.add(data.buffer)
      seen.add(data.buffer)
      views.set(name, data)
    }
    for (const name of names) {
      const data = views.get(name)
      if (!data) throw new Error('推論出力がありません: ' + name)
      const { buffer } = data
      const direct = buffer instanceof ArrayBuffer && !('resizable' in buffer && buffer.resizable) && data.byteLength > 0 &&
        data.byteOffset === 0 && data.byteLength === buffer.byteLength && !aliased.has(buffer)
      packetFrom(name, data, direct ? buffer : undefined)
    }
  } else {
    // Preserve the former download/release order if CPU ownership is unproven.
    for (const name of names) {
      const data = await outputs[name].getData()
      if (!ArrayBuffer.isView(data)) throw new Error('数値テンソル以外の出力は未対応です。')
      packetFrom(name, data)
    }
  }

  return {
    packets,
    diagnostics: {
      count: names.length, bytes, transferBytes: bytes, copyCount: names.length - directOutputs,
      copiedBytes, avoidedCopyBytes: bytes - copiedBytes, directOutputs,
      transferMode: directOutputs === 0 ? 'copy' : directOutputs === names.length ? 'direct' : 'mixed',
    },
  }
}
