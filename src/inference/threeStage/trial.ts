import type { TokenCount } from './protocol'

export const fixedTrialPrompt = '1 + 1 の答えを数字だけで答えてください。'

export function stageEndpoints(values: readonly string[]) {
  if (values.length < 2 || values.length > 3) throw new Error('子A・子Bと、任意の子Cの URL を指定してください。')
  const [a, b, c] = values.map(value => value.trim())
  return [a, b, c || a]
}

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
  // Stage 3 may share child A. A third origin, when supplied, must also be a separate site.
  const children = [...new Map(stages.map(url => [url.origin, url])).values()]
  if (children.length < 2) return 'same'
  const pairs = children.flatMap((url, index) => [compareSites(parent, url),
    ...children.slice(index + 1).map(candidate => compareSites(url, candidate))])
  if (pairs.includes('same')) return 'same'
  return pairs.every(pair => pair === 'distinct') ? 'distinct' : 'unknown'
}
