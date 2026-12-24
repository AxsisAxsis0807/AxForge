import type { WeightRoute } from './stagedInference'

export const lifecycleProfiles = ['Ultra Low Memory', 'Balanced', 'Performance', 'Retained Stages'] as const
export type LifecycleProfile = typeof lifecycleProfiles[number]

export function lifecyclePolicy(profile: LifecycleProfile, route: WeightRoute) {
  if (!lifecycleProfiles.includes(profile)) throw new Error('未対応の Worker ライフサイクルです。')
  return { reuseWeightReferences: route === 'A' || profile !== 'Ultra Low Memory',
    releaseWorkerAfterStage: profile !== 'Retained Stages', maxRetainedStages: profile === 'Retained Stages' ? 1 : 0 }
}

export function retentionAllowance(availableBytes: number, otherStageBytes: number, minimumResidentBytes: number) {
  const remaining = availableBytes - otherStageBytes
  return remaining > 0 && remaining >= minimumResidentBytes ? remaining : 0
}
