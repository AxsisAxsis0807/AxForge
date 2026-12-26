import type { InitializationTrace } from '../initializationTrace'
import type { Reporter } from './protocol'

const drainTimeoutMs = 10_000

export async function drainAndDestroyGpu(
  device: GPUDevice,
  trace: InitializationTrace,
  report: Reporter,
  checkGpuFailure: () => void,
  priorGpuFailure?: string,
) {
  const started = performance.now()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    report('GPU Queue Drain 開始', {
      observedGPUBytes: trace.currentGpuBytes(),
      observedWasmBytes: trace.currentWasmBytes(),
    })
    const workDone = device.queue.onSubmittedWorkDone()
    let deviceLoss: Error | undefined
    const lost = device.lost.then(info => {
      deviceLoss = new Error('WebGPU Device Lost: ' + info.message)
      throw deviceLoss
    })
    await Promise.race([
      lost,
      workDone,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('GPU Queue Drain timeout')), drainTimeoutMs)
      }),
    ])
    if (deviceLoss) throw deviceLoss
    checkGpuFailure()
    report('GPU Queue Drain 完了', {
      completed: true, priorGpuFailure, milliseconds: performance.now() - started, physicalRelease: '未確認',
    })
  } catch (error) {
    report('GPU Queue Drain 失敗', { completed: false, error: String(error), milliseconds: performance.now() - started })
    throw error
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    try {
      device.destroy()
    } catch (error) {
      report('GPU デバイス破棄要求失敗', { completed: false, error: String(error) })
      throw error
    }
    report('GPU デバイス破棄要求完了', {
      completed: true, physicalRelease: '未確認',
      observedGPUBytesAtDestroy: trace.currentGpuBytes(), observedWasmBytesAtDestroy: trace.currentWasmBytes(),
    })
  }
}
