import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/** scheme://host[:port] of an http(s) URL, or null. (Plain regex: this file is type-checked without DOM / Node typings.) */
function originOf(value: string | undefined): string | null {
  const match = /^(https?):\/\/([a-z0-9.-]+(?::\d{1,5})?)(?:[/?#]|$)/i.exec((value ?? '').trim())
  return match ? `${match[1].toLowerCase()}://${match[2].toLowerCase()}` : null
}

/**
 * Content-Security-Policy of the deployed site.
 *
 * The API / WebSocket and Supabase origins come from the same VITE_* variables the application uses, so
 * the policy always matches the build. Notes:
 *  - script-src 'self': no inline scripts, no eval, no third-party script hosts.
 *  - style-src needs 'unsafe-inline' because ECharts renders its HTML tooltips with inline style attributes.
 *  - fonts are self-hosted (@fontsource-variable), there is no third-party font / asset origin.
 *  - connect-src: API over HTTPS (REST, SignalR negotiate / SSE / long polling) and WSS (SignalR WebSocket),
 *    plus Supabase auth.
 */
function buildCsp(env: Record<string, string>): { csp: string; missing: string[] } {
  const api = originOf(env.VITE_API_BASE_URL)
  const supabase = originOf(env.VITE_SUPABASE_URL)
  const missing: string[] = []
  if (!api) missing.push('VITE_API_BASE_URL')
  if (!supabase) missing.push('VITE_SUPABASE_URL')

  const connect = ["'self'"]
  if (api) connect.push(api, api.replace(/^http/, 'ws'))
  if (supabase) connect.push(supabase)

  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connect.join(' ')}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    'upgrade-insecure-requests',
  ].join('; ')
  return { csp, missing }
}

/**
 * Emits dist/_headers (Netlify) with the CSP and cache rules. The static security headers that do not
 * depend on the environment live in netlify.toml.
 */
function netlifyHeaders(env: Record<string, string>): Plugin {
  return {
    name: 'tradingx-netlify-headers',
    apply: 'build',
    generateBundle() {
      const { csp, missing } = buildCsp(env)
      if (missing.length > 0) {
        this.warn(
          `${missing.join(', ')} not set at build time: the generated CSP only allows same-origin connections ` +
            'and the application will show its configuration error screen in production.',
        )
      }
      const lines = [
        '/*',
        `  Content-Security-Policy: ${csp}`,
        '',
        '# Fingerprinted build output can be cached forever; the HTML entry must always be revalidated.',
        '/assets/*',
        '  Cache-Control: public, max-age=31536000, immutable',
        '',
        '/index.html',
        '  Cache-Control: no-cache',
        '',
      ]
      this.emitFile({ type: 'asset', fileName: '_headers', source: lines.join('\n') })
    },
  }
}

export default defineConfig(({ mode }) => {
  // Reads .env* files of this directory and VITE_* variables of the build environment (Netlify).
  const env = loadEnv(mode, '.', 'VITE_')

  return {
    plugins: [react(), tailwindcss(), netlifyHeaders(env)],
    server: {
      port: 5173,
      proxy: {
        '/api': {
          target: 'http://localhost:5080',
          changeOrigin: true,
        },
        '/hub': {
          target: 'http://localhost:5080',
          ws: true,
          changeOrigin: true,
        },
      },
    },
    build: {
      sourcemap: false,
      chunkSizeWarningLimit: 1200,
      // Never inline fonts as data: URLs: the CSP allows fonts from 'self' only (font-src 'self').
      assetsInlineLimit: (filePath) => (/\.(woff2?|ttf|otf|eot)$/i.test(filePath) ? false : undefined),
      rollupOptions: {
        output: {
          manualChunks: {
            echarts: ['echarts'],
            charts: ['lightweight-charts'],
            signalr: ['@microsoft/signalr'],
          },
        },
      },
    },
  }
})
