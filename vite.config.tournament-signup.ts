import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import cssInjectedByJsPlugin from 'vite-plugin-css-injected-by-js'

export default defineConfig(({ mode }) => {
  const flags = loadEnv(mode, process.cwd(), 'VITE_LK1_')
  const isDevBundle = mode === 'dev'

  return {
    plugins: [
      react(),
      cssInjectedByJsPlugin(),
    ],
    define: {
      'import.meta.env.VITE_LK1_MATRIX_TOURNAMENT': JSON.stringify(flags.VITE_LK1_MATRIX_TOURNAMENT ?? '1'),
      'process.env': {},
      'process.env.NODE_ENV': JSON.stringify('production'),
    },
    build: {
      emptyOutDir: false,
      cssCodeSplit: false,
      assetsInlineLimit: 4096,
      lib: {
        entry: 'src/tournament-signup.tsx',
        name: 'LKWidget',
        fileName: () => (isDevBundle ? 'tournament-signup-dev.js' : 'tournament-signup.js'),
        formats: ['iife'],
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  }
})
