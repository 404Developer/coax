import { defineConfig } from 'vitest/config'
import solid from 'vite-plugin-solid'
import { readFileSync } from 'node:fs'

const version = JSON.parse(readFileSync('package.json', 'utf8')).version as string

// Modes: desktop (Tauri), android, webos, and web (development and tests).
export default defineConfig(({ mode }) => {
  const platform = ['desktop', 'android', 'webos'].includes(mode) ? mode : 'web'
  // webOS 5 is Chromium 68. Android TV WebViews update through the Play Store,
  // but sideloaded boxes can be years behind.
  const target = platform === 'webos' ? 'chrome68' : platform === 'android' ? 'chrome79' : 'chrome120'
  return {
    root: 'ui',
    base: './',
    plugins: [
      solid(),
      // Packaged webOS apps run from file://, where module scripts are blocked.
      platform === 'android' && {
        name: 'tv-viewport',
        transformIndexHtml: (html: string) => html.replace('width=device-width, initial-scale=1', 'width=1920'),
      },
      platform === 'webos' && {
        name: 'classic-script',
        transformIndexHtml: { order: 'post' as const, handler: (html: string) => html.replace(/<script type="module" crossorigin/g, '<script defer').replace(/<link rel="stylesheet" crossorigin/g, '<link rel="stylesheet"') },
      },
    ],
    define: { __PLATFORM__: JSON.stringify(platform), __VERSION__: JSON.stringify(version) },
    clearScreen: false,
    server: { port: 5199, strictPort: true, host: '127.0.0.1' },
    build: {
      outDir: `../dist/${platform}`,
      emptyOutDir: true,
      target,
      cssTarget: target,
      modulePreload: false,
      chunkSizeWarningLimit: 4000,
      rollupOptions: { output: platform === 'webos' ? { format: 'iife' as const, inlineDynamicImports: true } : {} },
    },
    worker: { format: 'iife' as const },
    test: { root: '.', include: ['tests/unit/**/*.test.ts'], environment: 'node' },
  }
})
