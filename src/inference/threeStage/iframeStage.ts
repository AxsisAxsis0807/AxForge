import { buildIdentity, checkBuildIdentity } from './buildIdentity'
import { fixture } from './fixture'
import { checkedPackets, isEnvelope, stageIds, stageUrl, type Envelope, type ReplyKind } from './iframeProtocol'
import type { realStage } from './realStage'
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
  const port = ports[0]
  try {
    checkBuildIdentity(data.identity)
  } catch (error) {
    const { version, requestId, runId } = data
    port.postMessage({ version, stage, requestId, runId, kind: 'error', error: String(error) })
    port.close()
    return
  }
  window.removeEventListener('message', accept)
  const specs = fixture.stages[stage - 1]
  const abort = new AbortController()
  let requestId = data.requestId
  let lastRun = 0
  let real: ReturnType<typeof realStage> | undefined
  let initializing = false
  let running = false
  let realBusy = false
  let realRun = 0
  let eventRequest: Envelope | undefined
  function report(request: Envelope, phase: string, values?: Record<string, unknown>) {
    if (abort.signal.aborted) return
    const { version, stage, requestId, runId } = request
    port.postMessage({ version, stage, requestId, runId, kind: 'stage-event', phase, values })
  }
  function release() {
    abort.abort()
    void real?.cleanup().catch(() => {})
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
    const isReal = request.kind === 'real' && real && request.runId > 0 &&
      request.runId >= realRun && (request.action === 'cancel' || (!running && !realBusy))
    const isNewRun = request.kind === 'run' && real && !running && !realBusy && !real.active() && request.runId > lastRun
    if (!isControl && !isNewRun && !isReal) return
    requestId = request.requestId
    switch (request.kind) {
      case 'release':
        release()
        return
      case 'ping':
        reply(request, 'pong')
        return
      case 'init': {
        if (real || initializing) return
        initializing = true
        const received = performance.now()
        const progress = (phase: string, completed = false) => report(request, phase, {
          completed, childMilliseconds: performance.now() - received, childVisibility: document.visibilityState,
        })
        try {
          progress('init 受信完了', true)
          progress('内部初期化開始')
          const { realStage } = await import('./realStage')
          if (abort.signal.aborted) return
          real = realStage(stage, abort.signal, (phase, values) => {
            if (eventRequest) report(eventRequest, phase, values)
          })
          progress('内部初期化完了', true)
          progress('ready 送信開始')
          reply(request, 'ready')
        } catch (error) {
          reply(request, 'error', undefined, ('内部初期化: ' + String(error)).slice(0, 1000))
        } finally {
          initializing = false
        }
        return
      }
      case 'real': {
        if (!real) return
        const cancelling = request.action === 'cancel'
        if (cancelling) realRun = request.runId
        if (!cancelling) {
          if (['prepare', 'begin', 'probe', 'blob-probe', 'certify-head', 'resume', 'release-retained'].some(action => request.action === action) && request.runId <= realRun) return
          realBusy = true
          realRun = request.runId
          eventRequest = request
        }
        try {
          const result = await real.execute(request)
          if (abort.signal.aborted) return
          port.postMessage({ version: request.version, stage, requestId: request.requestId, runId: request.runId,
            kind: 'real-result', sentAt: performance.timeOrigin + performance.now(), ...result }, [
            ...('graph' in result && result.graph ? [result.graph] : []),
            ...('packets' in result && result.packets ? transferList(result.packets) : []),
          ])
        } catch (error) {
          reply(request, 'error', undefined, String(error).slice(0, 1000))
        } finally {
          if (!cancelling) { realBusy = false; eventRequest = undefined }
        }
        return
      }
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
  port.start()
  window.addEventListener('pagehide', release, { once: true })
  port.postMessage({ version: data.version, stage, requestId, runId: 0, kind: 'connected', identity: buildIdentity })
}

window.addEventListener('message', accept)
