import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { resolve } from 'node:path';

function computeBuildId() {
  if (process.env.VITE_BUILD_ID) return process.env.VITE_BUILD_ID;
  let sha = 'local';
  try { sha = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim() || 'local'; } catch (_) { }
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${sha}`;
}
const APP_BUILD_ID = computeBuildId();

const apiProxy = {
  '/api': {
    target: process.env.VITE_API_TARGET || 'http://localhost:3001',
    changeOrigin: true
  }
};

export default defineConfig({
  define: {
    __APP_BUILD_ID__: JSON.stringify(APP_BUILD_ID)
  },
  plugins: [
    react(),
    {
      name: 'emit-version-manifest',
      closeBundle() {
        try {
          fs.writeFileSync(
            resolve(__dirname, 'dist/version.json'),
            JSON.stringify({ buildId: APP_BUILD_ID, builtAt: new Date().toISOString() }, null, 2)
          );
        } catch (_) { }
      }
    }
  ],
  server: {
    host: true, // Expose to all network interfaces (LAN / Wi-Fi)
    port: parseInt(process.env.VITE_PORT || '5173', 10),
    strictPort: true,
    allowedHosts: true,
    proxy: apiProxy
  },
  preview: {
    host: true,
    port: parseInt(process.env.VITE_PORT || '5173', 10),
    strictPort: true,
    allowedHosts: true,
    proxy: apiProxy
  },
  build: {
    sourcemap: false, // Strictly hide and suppress source maps in all production builds
    minify: 'esbuild',
    cssMinify: true,
    rollupOptions: {
      // Two pages: the LottoTrack Pro site (/, /signin, /signup) and the POS app (/app/)
      input: {
        site: resolve(__dirname, 'index.html'),
        app: resolve(__dirname, 'app/index.html')
      }
    }
  },
  esbuild: {
    legalComments: 'none' // Remove comments from production bundles
  }
});
