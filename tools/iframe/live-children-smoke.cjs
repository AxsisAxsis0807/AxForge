const assert = require('node:assert/strict')
const { chromium } = require('playwright')

async function main() {
  const browser = await chromium.launch({ channel: 'chromium', args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] })
  try {
    const page = await browser.newPage({ permissions: ['clipboard-read', 'clipboard-write'] })
    const base = 'https://axsisaxsis0807.github.io/AxForge/'
    const expected = new Set([process.env.VITE_IFRAME_STAGE_A_URL, process.env.VITE_IFRAME_STAGE_B_URL])
    const loaded = new Set()
    page.on('response', async response => {
      const url = response.url().split('?')[0]
      if (expected.has(url) && response.ok() && (await response.request().allHeaders())['sec-fetch-site'] === 'cross-site') loaded.add(url)
    })
    await page.goto(base)
    await page.getByRole('button', { name: '推論検証', exact: true }).click()
    await page.getByRole('button', { name: '1. 三段階推論実験', exact: true }).click()
    await page.getByRole('button', { name: '8. Cross-Site Iframe Backend を選択' }).click()
    const panel = page.getByRole('region', { name: '別サイト iframe 診断' })
    await panel.getByRole('button', { name: /^9\./ }).click()
    await panel.getByText('3 ステージ接続済み', { exact: true }).waitFor()
    await panel.getByRole('button', { name: /^10\./ }).click()
    try {
      await panel.getByText('小型比較合格 · 出力 8, 11, 14, 17', { exact: true }).waitFor({ timeout: 45000 })
    } catch (error) {
      console.error(await panel.innerText())
      throw error
    }
    assert.deepEqual(loaded, expected)
    await panel.getByRole('button', { name: /^12\./ }).click()
    await panel.getByText('iframe 診断ログをコピーしました。').waitFor()
    const { log } = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
    assert.deepEqual(log.filter(({ phase }) => / · (iframe 読み込み開始|ready 受信完了)$/.test(phase))
      .map(({ phase }) => phase), [1, 2, 3].flatMap(stage => [
        'Stage ' + stage + ' · iframe 読み込み開始', 'Stage ' + stage + ' · ready 受信完了',
      ]))
    console.log('PASS: published parent waits for each stage to become ready before mounting the next')
    console.log('PASS: live cross-site children connected to published parent and returned 8, 11, 14, 17')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
