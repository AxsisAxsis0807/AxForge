import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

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

export default defineConfig({
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(process.env.GITHUB_SHA || process.env.VITE_BUILD_ID || new Date().toISOString()),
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
  worker: { format: 'es', plugins: () => [transformersRuntime()] },
  plugins: [transformersRuntime(), react(), tailwindcss()],
})
