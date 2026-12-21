import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const build = process.env.GITHUB_SHA || process.env.VITE_BUILD_ID || new Date().toISOString()
const metadata = (name: string) => JSON.parse(readFileSync(new URL('./src/inference/threeStage/' + name, import.meta.url), 'utf8'))
const { protocol, embeddingGraphHash, routes } = metadata('identityData.json')
const recipe = metadata('qwenRecipe.json')
const identityJson = JSON.stringify({ protocol, build, revision: recipe.revision,
  graphs: [recipe.source_sha256, embeddingGraphHash, ...recipe.stages.map((stage: { sha256: string }) => stage.sha256)].join('/'), routes })
function buildManifest(): Plugin {
  return {
    name: 'axforge-build-manifest',
    configureServer(server) {
      server.middlewares.use('/axforge-build.json', (_request, response) => {
        response.setHeader('Content-Type', 'application/json')
        response.setHeader('Cache-Control', 'no-store')
        response.end(identityJson)
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'axforge-build.json', source: identityJson })
    },
  }
}

const runtimePath = fileURLToPath(new URL('./src/inference/ortRuntime.ts', import.meta.url))

function transformersRuntime(): Plugin {
  return {
    name: 'axforge-transformers-ort',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === 'onnxruntime-web/webgpu' && importer?.split('?')[0].endsWith('/transformers/dist/transformers.web.js')) {
        return runtimePath
      }
    },
  }
}

function isolateStageWorkerEntry(): Plugin {
  return {
    name: 'axforge-isolate-stage-worker-entry',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(chunk => chunk.type === 'chunk' && chunk.isEntry &&
        chunk.facadeModuleId?.endsWith('/threeStage/stage.worker.ts'))
      if (!entry) return
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue
        if (chunk.imports.includes(entry.fileName) || chunk.dynamicImports.includes(entry.fileName)) {
          this.error(`${chunk.fileName} imports the stage worker entry ${entry.fileName}`)
        }
      }
    },
  }
}

function checkTokenizerWorker(): Plugin {
  return {
    name: 'axforge-tokenizer-worker-isolation',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find(chunk => chunk.type === 'chunk' &&
        chunk.facadeModuleId?.endsWith('/tokenizerCandidate.worker.ts'))
      if (!entry) return
      const seen = new Set<string>()
      let bytes = 0
      const visit = (name: string) => {
        if (seen.has(name)) return
        seen.add(name)
        const chunk = bundle[name]
        if (chunk?.type !== 'chunk') this.error('Unexpected tokenizer worker import: ' + name)
        if (Object.keys(chunk.modules).some(id => /onnxruntime|ortRuntime|transformers[\/]|inference[\/]engine\.ts|\.wasm(?:\?|$)/i.test(id))) {
          this.error('Tokenizer worker contains an inference runtime dependency: ' + name)
        }
        bytes += Buffer.byteLength(chunk.code)
        for (const dependency of [...chunk.imports, ...chunk.dynamicImports]) {
          if (dependency === entry.fileName) this.error('Tokenizer worker bootstrap is imported by ' + name)
          visit(dependency)
        }
      }
      visit(entry.fileName)
      this.info(`Tokenizer worker dependency closure: ${seen.size} JS chunks, ${bytes} bytes`)
    },
  }
}

export default defineConfig({
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(build),
    '__AXFORGE_BUILD_IDENTITY__': identityJson,
  },
  resolve: { conditions: ['module', 'browser', 'development|production', 'onnxruntime-web-use-extern-wasm'] },
  // Keep the SDK's ORT import visible to the resolver in the dev server as well.
  optimizeDeps: { exclude: ['@huggingface/transformers', 'onnxruntime-web/webgpu', 'onnxruntime-web/jspi'] },
  build: {
    rolldownOptions: {
      input: {
        app: fileURLToPath(new URL('./index.html', import.meta.url)),
        iframeStage: fileURLToPath(new URL('./iframe-stage.html', import.meta.url)),
      },
    },
  },
  worker: { format: 'es', plugins: () => [transformersRuntime(), isolateStageWorkerEntry(), checkTokenizerWorker()] },
  plugins: [buildManifest(), transformersRuntime(), react(), tailwindcss()],
})
