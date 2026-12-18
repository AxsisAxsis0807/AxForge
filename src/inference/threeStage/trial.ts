import type { TokenCount } from './protocol'

export const fixedTrialPrompt = '1 + 1 の答えを数字だけで答えてください。'

export function checkTrialStart(count: TokenCount, prompt: string, prefix?: readonly number[], initialPassed = false) {
  if (!initialPassed && prompt !== fixedTrialPrompt) throw new Error('初回の実4B試行は固定入力を使用してください。')
  if (count > 1 && (prefix?.length ?? 0) < count / 2) throw new Error('直前のトークン段階が未成功です。')
}

export function checkTrialPrefix(ids: number[], prefix?: readonly number[]) {
  if (prefix && ids.some((id, index) => index < prefix.length && id !== prefix[index])) {
    throw new Error('同じ設定の前段階と生成トークンの先頭が一致しません。')
  }
}

// Browser evidence for arbitrary public suffixes belongs to the deployment
// check. These cases alone can be classified without a suffix database.
export function compareSites(left: URL, right: URL) {
  if (left.hostname === right.hostname) return 'same'
  const fixedHost = (host: string) => /^(?:localhost|127\.0\.0\.1|\[::1\]|[a-z0-9-]+\.github\.io)$/.test(host)
  return fixedHost(left.hostname) && fixedHost(right.hostname) ? 'distinct' : 'unknown'
}

export function deploymentSites(parent: URL, stages: URL[]) {
  const parentPairs = stages.map(url => compareSites(parent, url))
  if (parentPairs.includes('same')) return 'same'
  const preparationPairs = stages.map(url => stages.map(candidate => compareSites(url, candidate)))
  if (preparationPairs.some(pairs => pairs.every(pair => pair === 'same'))) return 'same'
  return parentPairs.every(pair => pair === 'distinct') && preparationPairs.every(pairs => pairs.includes('distinct'))
    ? 'distinct' : 'unknown'
}
