/// <reference types="@webgpu/types" />

import type { InitializationSnapshot, InitializationTrace } from './initializationTrace'

type GpuPolicy = {
  beforeCreate?: (requestedBytes: number, outstandingBytes: number, staging: boolean) => void
  onFailure?: (error: Error) => void
}

export function observeGpu(device: GPUDevice, trace: InitializationTrace, policy?: GpuPolicy) {
  const restores: (() => void)[] = []
  const staging = new WeakSet<GPUBuffer>()
  const submitted = new WeakMap<GPUCommandBuffer, number>()
  let active = true
  const stats: NonNullable<InitializationSnapshot['gpu']> = {
    createRequests: 0, maxRequestedBytes: 0, maxStagingBytes: 0, buffersWithoutObservedDestroy: 0,
    bytesWithoutObservedDestroy: 0, peakBytesWithoutObservedDestroy: 0, submittedStagingCopyBytes: 0, queueWriteBytes: 0,
    buffersCreated: 0, buffersDestroyed: 0, bufferBytesCreated: 0, bufferBytesDestroyed: 0,
    bindGroupsCreated: 0, commandEncodersCreated: 0, commandBuffersFinished: 0, queueSubmissions: 0,
  }
  trace.sampleGpu(stats)

  function hook<T extends object, K extends keyof T>(object: T, key: K, replacement: (original: T[K]) => T[K], restore = true) {
    const own = Object.getOwnPropertyDescriptor(object, key)
    try {
      Object.defineProperty(object, key, { configurable: true, writable: true, value: replacement(object[key]) })
      if (restore) restores.push(() => own ? Object.defineProperty(object, key, own) : Reflect.deleteProperty(object, key))
    } catch {
      trace.noteUnavailable(`WebGPU ${String(key)} の観測を取り付けられませんでした。`)
    }
  }

  function countDelta(bytes: number, count: number) {
    stats.bytesWithoutObservedDestroy += bytes
    stats.buffersWithoutObservedDestroy += count
    stats.peakBytesWithoutObservedDestroy = Math.max(stats.peakBytesWithoutObservedDestroy, stats.bytesWithoutObservedDestroy)
    trace.sampleGpu(stats)
  }

  hook(device, 'createBuffer', (original) => function (this: GPUDevice, descriptor) {
    const { size, usage, mappedAtCreation = false } = descriptor
    const isStaging = mappedAtCreation && !!(usage & GPUBufferUsage.COPY_SRC)
    const end = trace.start(isStaging ? 'gpu-staging' : 'gpu-buffer', 'api', { bytes: size, usage, mappedAtCreation })
    stats.createRequests++
    stats.maxRequestedBytes = Math.max(stats.maxRequestedBytes, size)
    if (isStaging) stats.maxStagingBytes = Math.max(stats.maxStagingBytes, size)
    trace.sampleGpu(stats)
    let buffer: GPUBuffer
    try {
      if (policy && Number.isSafeInteger(size) && size >= 0) {
        if (size > device.limits.maxBufferSize) {
          const error = new Error('GPUBuffer 要求が maxBufferSize を超えます。')
          policy.onFailure?.(error)
          throw error
        }
        policy.beforeCreate?.(size, stats.bytesWithoutObservedDestroy, isStaging)
      }
      buffer = original.call(this, descriptor)
    } catch (error) {
      end({ error: String(error).slice(0, 300) }, true)
      throw error
    }
    end({ returnedSize: buffer.size })
    stats.buffersCreated++
    stats.bufferBytesCreated += size
    countDelta(size, 1)
    if (isStaging) {
      staging.add(buffer)
      hook(buffer, 'getMappedRange', (getMappedRange) => function (this: GPUBuffer, offset, size) {
        const range = getMappedRange.call(this, offset, size)
        if (active) trace.mark('gpu-map', 'api', { bytes: range.byteLength, offset: offset ?? 0 })
        return range
      }, false)
    }
    let destroyed = false
    hook(buffer, 'destroy', (destroy) => function (this: GPUBuffer) {
      destroy.call(this)
      if (active && !destroyed) {
        destroyed = true
        stats.buffersDestroyed++
        stats.bufferBytesDestroyed += size
        countDelta(-size, -1)
        trace.mark('gpu-release', 'api', { bytes: size })
      }
    }, false)
    return buffer
  })
  hook(device, 'createBindGroup', (original) => function (this: GPUDevice, descriptor) {
    const group = original.call(this, descriptor)
    stats.bindGroupsCreated++
    trace.sampleGpu(stats)
    return group
  })
  hook(device, 'createCommandEncoder', (original) => function (this: GPUDevice, descriptor) {
    const encoder = original.call(this, descriptor)
    stats.commandEncodersCreated++
    trace.sampleGpu(stats)
    let encodedBytes = 0
    hook(encoder, 'copyBufferToBuffer', (copy) => function (this: GPUCommandEncoder, ...args: unknown[]) {
      Reflect.apply(copy, this, args)
      const bytes = args[4]
      if (active && args.length === 5 && typeof bytes === 'number' && staging.has(args[0] as GPUBuffer)) {
        encodedBytes += bytes
        trace.mark('gpu-copy', 'api', { bytes })
      }
    } as GPUCommandEncoder['copyBufferToBuffer'], false)
    hook(encoder, 'finish', (finish) => function (this: GPUCommandEncoder, descriptor) {
      const commands = finish.call(this, descriptor)
      if (active) {
        if (encodedBytes) submitted.set(commands, encodedBytes)
        stats.commandBuffersFinished++
        trace.sampleGpu(stats)
      }
      return commands
    }, false)
    return encoder
  })
  hook(device.queue, 'submit', (original) => function (this: GPUQueue, commands) {
    // ORT passes an array. Leave other iterables untouched.
    let bytes = 0
    if (Array.isArray(commands)) for (const command of commands) bytes += submitted.get(command) ?? 0
    original.call(this, commands)
    stats.queueSubmissions++
    if (bytes) {
      stats.submittedStagingCopyBytes += bytes
      trace.mark('gpu-submit', 'api', { bytes })
    }
    trace.sampleGpu(stats)
  })
  hook(device.queue, 'writeBuffer', (original) => function (this: GPUQueue, buffer, offset, data, dataOffset = 0, size) {
    const view = ArrayBuffer.isView(data) ? data as ArrayBufferView & { BYTES_PER_ELEMENT?: number } : undefined
    const unit = view?.BYTES_PER_ELEMENT ?? 1
    const bytes = size === undefined ? data.byteLength - dataOffset * unit : size * unit
    Reflect.apply(original, this, [buffer, offset, data, dataOffset, size])
    stats.queueWriteBytes += bytes
    trace.mark('gpu-write', 'api', { bytes })
    trace.sampleGpu(stats)
  })
  const error = (event: GPUUncapturedErrorEvent) => {
    const kind = event.error.constructor.name
    const allocation = typeof GPUOutOfMemoryError !== 'undefined' && event.error instanceof GPUOutOfMemoryError
    if (allocation) policy?.onFailure?.(new Error('WebGPU Out of Memory: ' + event.error.message))
    trace.mark('gpu-error', 'api', {
      kind, message: event.error.message.slice(0, 300), failureKind: allocation ? 'allocation-failed' : 'gpu-error',
    })
  }
  device.addEventListener('uncapturederror', error)
  void device.lost.then((info) => {
    if (active && info.reason !== 'destroyed') {
      policy?.onFailure?.(new Error('WebGPU Device Lost: ' + info.message))
      trace.mark('gpu-lost', 'api', { reason: info.reason, message: info.message.slice(0, 300) })
      trace.flush()
    }
  })
  return () => {
    active = false
    device.removeEventListener('uncapturederror', error)
    for (const restore of restores.reverse()) restore()
  }
}
