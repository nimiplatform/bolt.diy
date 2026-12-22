import { execFileSync } from 'node:child_process';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import react from '@vitejs/plugin-react';
import UnoCSS from 'unocss/vite';
import { defineConfig, loadEnv } from 'vite';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import pkg from './package.json' with { type: 'json' };

const getGitHash = () => {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return 'no-git-info';
  }
};

export default defineConfig(({ mode }) => ({
  plugins: [
    nimiAppVitePlugin({
      root: import.meta.dirname,
      env: { ...loadEnv(mode, import.meta.dirname, ''), ...process.env },
      credentialMode: 'same-origin-cookie',
    }),
    react(),
    UnoCSS(),
    nodePolyfills({ include: ['path', 'buffer', 'process'] }),
  ],

  // This renderer gets its model and workspace from the shell, never from VITE_* connector credentials.
  envPrefix: [],
  define: {
    'import.meta.env.BOLT_NIMI': 'true',
    'import.meta.env.BOLT_NIMI_WEB': 'true',
    __APP_VERSION: JSON.stringify(pkg.version),
    __COMMIT_HASH: JSON.stringify(getGitHash()),
  },
  resolve: {
    tsconfigPaths: true,
    dedupe: ['react', 'react-dom', 'react/jsx-runtime'],
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  },
  build: {
    target: 'esnext',
  },
}));
