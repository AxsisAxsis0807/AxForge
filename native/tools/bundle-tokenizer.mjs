import { build } from 'vite'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

await build({
  configFile: false,
  publicDir: false,
  build: {
    emptyOutDir: false,
    outDir: 'native/App/Fixtures',
    target: 'es2022',
    minify: false,
    lib: {
      entry: 'native/tools/tokenizer-entry.ts',
      name: 'AxForgeTokenizer',
      formats: ['iife'],
      fileName: () => 'native-tokenizer.js',
    },
  },
})

const notices = []
for (const name of ['@huggingface/jinja', '@huggingface/tokenizers']) {
  const root = join('node_modules', name)
  const { version, license } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const names = (await readdir(root)).filter(file => /^(licen[cs]e|notice|copying)(\..+)?$/i.test(file)).sort()
  if (!names.some(file => /^(licen[cs]e|copying)(\..+)?$/i.test(file))) {
    throw new Error(`License file missing from ${name}@${version}`)
  }
  for (const file of names) {
    const contents = await readFile(join(root, file), 'utf8')
    notices.push(`${name}@${version} (${license}) — ${file}\n\n${contents}`)
  }
}
await writeFile('native/App/Fixtures/native-tokenizer-notices.txt', notices.join('\n\n'))
