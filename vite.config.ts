import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  define: {
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(process.env.GITHUB_SHA || process.env.VITE_BUILD_ID || new Date().toISOString()),
  },
  worker: { format: 'es' },
  plugins: [react(), tailwindcss()],
})
