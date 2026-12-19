const assert = require('node:assert/strict')
const { resolve, sep } = require('node:path')
const { chromium } = require('playwright')

async function main() {
  const browser = await chromium.launch({ channel: 'chromium', args: ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-features=Vulkan', '--disable-vulkan-surface'] })
  try {
    const page = await browser.newPage()
    const base = 'https://axsisaxsis0807.github.io/AxForge/'
    const directory = resolve('dist')
    // Load the release candidate at the real parent origin in this test only.
    // Child requests go to the actual deployed Pages sites unchanged.
    await page.route(base + '**', async route => {
      const pathname = new URL(route.request().url()).pathname.slice('/AxForge/'.length)
      const file = resolve(directory, pathname || 'index.html')
      assert.ok(file.startsWith(directory + sep))
      await route.fulfill({ path: file })
    })
    const expected = new Set([process.env.VITE_IFRAME_STAGE_A_URL, process.env.VITE_IFRAME_STAGE_B_URL])
    const loaded = new Set()
    page.on('response', response => {
      const url = response.url().split('?')[0]
      if (expected.has(url) && response.ok()) loaded.add(url)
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
    console.log('PASS: live cross-site children connected to release candidate and returned 8, 11, 14, 17')
  } finally {
    await browser.close()
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
