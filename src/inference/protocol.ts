import type { CacheDigest } from './cacheIntegrity'
import type { InitializationSnapshot } from './initializationTrace'

export const buildId = import.meta.env.VITE_BUILD_ID || 'local-dev'
export const modelId = 'onnx-community/Qwen3.5-4B-ONNX-OPT'
export const dtype = 'q4f16'
export const ortVersion = '1.31.0-dev.20260914-8d85527a0'
export const engine = `Transformers.js 4.3.2 / ONNX Runtime Web ${ortVersion}`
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
export type Manifest = { revision: string; license?: string; files: Record<string, number>; digests?: Record<string, CacheDigest> }
export type Metrics = { firstTokenMs?: number; tokens: number; tokensPerSecond?: number }
export type LoadMode = 'standard' | 'opfs' | 'no-folding' | 'ultra-low-memory'
export type WasmRuntime = { backend: 'JSPI' | 'Asyncify'; fallback?: string }
export type WeightProgress = {
  method: 'whole' | 'sync' | 'blob'
  total: number
  cumulative: number
  unique?: number
  ranges: number
  unit?: number
  path?: string
  maxBuffer?: number
  at?: number
}
export type Command =
  | { action: 'inspect'; requestJspi: boolean; strictJspi?: true }
  | { action: 'download' | 'cancelDownload' | 'stop' | 'release' | 'clear' }
  | { action: 'load'; mode: LoadMode; trace?: true }
  | { action: 'generate'; prompt: string }
export type Request = { id: string; command: Command } | { ping: true }

export const stages = {
  startup: ['Worker 起動・環境確認', 60_000],
  probe: ['Worker の WebGPU 確認', 60_000],
  sent: ['読み込み要求送信', 10_000],
  accepted: ['Worker 受理確認', 10_000],
  cacheLock: ['キャッシュロック取得', 15_000],
  manifest: ['マニフェスト読み込み', 30_000],
  files: ['OPFS ファイル検査', 45_000],
  sessionLock: ['モデルセッションロック取得', 15_000],
  engine: ['推論エンジンのインポート', 90_000],
  config: ['モデル設定読み込み', 45_000],
  tokenizer: ['トークナイザー初期化', 90_000],
  adapter: ['WebGPU アダプター取得', 45_000],
  device: ['GPU デバイス初期化', 60_000],
  external: ['OPFS 外部重みの準備', 90_000],
  onnx: ['WASM・ONNX グラフ・外部重み・セッション初期化（SDK 内部）', 900_000],
  cacheRelease: ['キャッシュロック解放確認', 15_000],
  complete: ['モデル読み込み完了', 0],
} as const
export type LoadStage = Exclude<keyof typeof stages, 'startup' | 'sent' | 'accepted'>

export type Update =
  | { type: 'hello'; build: string }
  | { type: 'pong' }
  | { type: 'accepted'; id: string }
  | { type: 'rejected'; id: string; phase: Phase; reason: string }
  | { type: 'finished'; id: string; success: boolean }
  | { type: 'file'; id: string; path: string; checked: number; total: number; milliseconds?: number }
  | { type: 'lock'; name: 'cache' | 'session'; state: 'waiting' | 'held' | 'busy' | 'released' }
  | { type: 'status'; phase: Phase }
  | { type: 'gpu'; gpu: Gpu }
  | { type: 'cache'; manifest: Manifest | null }
  | { type: 'progress'; file: string; received: number; total?: number }
  | { type: 'initialization-trace'; id: string; trace: InitializationSnapshot }
  | { type: 'weights'; id: string; progress: WeightProgress }
  | { type: 'runtime'; runtime: WasmRuntime }
  | { type: 'loaded'; milliseconds: number }
  | { type: 'restart'; fallback?: string }
  | { type: 'stage'; id: string; stage: LoadStage; at: number }
  | { type: 'text'; text: string }
  | { type: 'metrics'; metrics: Metrics }
  | { type: 'error'; error: string }
