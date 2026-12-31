import { build } from 'vite'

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
