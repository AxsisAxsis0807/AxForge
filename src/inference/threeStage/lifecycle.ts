import type { WeightRoute } from './stagedInference'

export const lifecycleProfiles = ['Ultra Low Memory', 'Balanced', 'Performance'] as const
export type LifecycleProfile = typeof lifecycleProfiles[number]

export function lifecyclePolicy(profile: LifecycleProfile, route: WeightRoute) {
  if (!lifecycleProfiles.includes(profile)) throw new Error('未対応の Worker ライフサイクルです。')
  return { reuseWeightReferences: route === 'A' || profile !== 'Ultra Low Memory',
    releaseWorkerAfterStage: true }
}
