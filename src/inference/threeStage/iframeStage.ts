import { fixture } from './fixture'
import { checkedPackets, isEnvelope, stageIds, stageUrl, type Envelope, type ReplyKind } from './iframeProtocol'
import { transferList, type Packets } from './tensors'
import { workerRunner } from './workerRunner'

const allowedOrigins = new Set<string>()
for (const value of (import.meta.env.VITE_IFRAME_PARENT_ORIGINS as string | undefined ?? '').split(',').filter(Boolean)) {
  const origin = value.trim()
  if (stageUrl(origin).origin !== origin) throw new Error('親ページの origin を指定してください。')
  allowedOrigins.add(origin)
}

function accept(event: MessageEvent<unknown>) {
  const { data, ports } = event
  if (window.parent === window || event.source !== window.parent || !allowedOrigins.has(event.origin) ||
      !isEnvelope(data) || data.kind !== 'connect' || data.requestId !== 1 || data.runId !== 0 || ports.length !== 1) {
    for (const port of ports) port.close()
    return
  }
  const stage = stageIds.find(id => String(id) === new URLSearchParams(location.search).get('stage'))
  if (stage !== data.stage) {
    ports[0].close()
    return
  }
  window.removeEventListener('message', accept)
  const port = ports[0]
  const specs = fixture.stages[stage - 1]
  const abort = new AbortController()
  let requestId = data.requestId
  let lastRun = 0
  let initialized = false
  let running = false
  function release() {
    abort.abort()
    port.onmessage = null
    port.onmessageerror = null
    port.close()
    window.removeEventListener('pagehide', release)
  }
  function reply(request: Envelope, kind: ReplyKind, packets?: Packets, error?: string) {
    if (abort.signal.aborted) return
    const { version, stage, requestId, runId } = request
    port.postMessage({ version, stage, requestId, runId, kind, packets, error }, packets ? transferList(packets) : [])
  }
  port.onmessage = async ({ data: request, ports }: MessageEvent<unknown>) => {
    for (const extra of ports) extra.close()
    if (ports.length || !isEnvelope(request) || request.stage !== stage || request.requestId <= requestId) return
    const isControl = request.runId === 0 && ['release', 'ping', 'init'].some(kind => request.kind === kind)
    const isNewRun = request.kind === 'run' && initialized && !running && request.runId > lastRun
    if (!isControl && !isNewRun) return
    requestId = request.requestId
    switch (request.kind) {
      case 'release':
        release()
        return
      case 'ping':
        reply(request, 'pong')
        return
      case 'init':
        if (!initialized) {
          initialized = true
          reply(request, 'ready')
        }
        return
      case 'run': {
        lastRun = request.runId
        try {
          const inputs = checkedPackets(request.packets, specs.inputs)
          running = true
          const result = await workerRunner(abort.signal, () => {})({
            kind: 'fixture', graph: specs.graph, weights: fixture.weights, inputs, backend: 'Asyncify',
          }, transferList(inputs), 'iframe Stage ' + stage)
          reply(request, 'result', checkedPackets(result.packets, specs.outputs))
        } catch (error) {
          reply(request, 'error', undefined, String(error).slice(0, 1000))
        } finally {
          running = false
        }
      }
    }
  }
  port.onmessageerror = release
  window.addEventListener('pagehide', release, { once: true })
  reply(data, 'connected')
}

window.addEventListener('message', accept)
