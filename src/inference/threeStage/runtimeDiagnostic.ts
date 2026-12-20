import { ortVersion } from '../protocol'
import { buildIdentity, checkBuildIdentity } from './buildIdentity'
import type { Backend } from './protocol'

export function runtimeDiagnostic(backend: Backend, origin: string) {
  return { identity: buildIdentity, ortVersion, backend, origin }
}

export type RuntimeDiagnostic = ReturnType<typeof runtimeDiagnostic>

export function checkRuntimeDiagnostic(value: RuntimeDiagnostic | undefined, backend: Backend, origin: string): asserts value is RuntimeDiagnostic {
  if (!value || buildIdentity.build === 'local-dev' || !buildIdentity.build ||
      !buildIdentity.revision || value.origin !== origin || value.ortVersion !== ortVersion || value.backend !== backend) {
    throw new Error('現在の実行 origin・ORT 版・バックエンドに一致する小型ランタイム診断が必要です。')
  }
  checkBuildIdentity(value.identity)
}
