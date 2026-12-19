import metadata from './identityData.json'

declare const __AXFORGE_BUILD_IDENTITY__: ReturnType<typeof makeBuildIdentity>

export const iframeVersion = metadata.protocol

function makeBuildIdentity() {
  return { protocol: iframeVersion, build: 'local-dev', revision: '', graphs: '', routes: metadata.routes }
}

export const buildIdentity = typeof __AXFORGE_BUILD_IDENTITY__ === 'undefined'
  ? makeBuildIdentity() : __AXFORGE_BUILD_IDENTITY__

export function checkBuildIdentity(value: unknown) {
  const received = value as Partial<typeof buildIdentity> | null | undefined
  for (const key of ['protocol', 'build', 'revision', 'graphs', 'routes'] as const) {
    if (received?.[key] !== buildIdentity[key]) {
      throw new Error('成果物の識別情報が不一致です (' + key + ')。同じビルドの親・ステージ・Worker を配備してください。')
    }
  }
}
