export const modelId = 'onnx-community/Qwen3.5-4B-ONNX-OPT'
export const dtype = 'q4f16'
export const engine = 'Transformers.js 4.3.2 / ONNX Runtime Web 1.31.0-dev.20260914-8d85527a0'
export const promptLimit = 128
export const generationLimit = 64

export type Phase = 'checking' | 'idle' | 'downloading' | 'loading' | 'ready' | 'generating' | 'stopping' | 'releasing' | 'clearing'
export type Gpu = {
  status: 'available' | 'unavailable'
  detail: string
  shaderF16?: boolean
  maxBufferSize?: number
  maxStorageBufferBindingSize?: number
  maxStorageBuffersPerShaderStage?: number
  storageQuota?: number
  storageUsage?: number
}
export type Manifest = { revision: string; license?: string; files: Record<string, number> }
export type Metrics = { firstTokenMs?: number; tokens: number; tokensPerSecond?: number }
export type LoadMode = 'standard' | 'opfs' | 'no-folding'
export type Command =
  | { action: 'inspect' | 'download' | 'cancelDownload' | 'stop' | 'release' | 'clear' }
  | { action: 'load'; mode: LoadMode }
  | { action: 'generate'; prompt: string }
export type Update =
  | { type: 'status'; phase: Phase }
  | { type: 'gpu'; gpu: Gpu }
  | { type: 'cache'; manifest: Manifest | null }
  | { type: 'progress'; file: string; received: number; total?: number }
  | { type: 'loaded'; milliseconds: number }
  | { type: 'restart' }
  | { type: 'stage'; stage: string }
  | { type: 'text'; text: string }
  | { type: 'metrics'; metrics: Metrics }
  | { type: 'error'; error: string }
