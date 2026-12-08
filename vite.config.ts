import { rendererPrebundles } from './scripts/vite-renderer-deps';
import { cloudflare } from '@cloudflare/vite-plugin';
import { reactRouter } from '@react-router/dev/vite';
import * as dotenv from 'dotenv';
import UnoCSS from 'unocss/vite';
import { defineConfig, type ViteDevServer } from 'vite';
import { optimizeCssModules } from 'vite-plugin-optimize-css-modules';
import { browserPolyfills } from './scripts/vite/browser-polyfills.ts';

const ReactCompilerConfig = {
  target: '19',
};

/*
 * Prevent miniflare from making an external network request to workers.cloudflare.com
 * for Request.cf during local dev, which causes 3-second TimeoutError warnings.
 */
process.env.CLOUDFLARE_CF_FETCH_ENABLED ??= 'false';

// Load environment variables without duplicate loading or console noise
dotenv.config({ path: ['.env.local', '.env'], quiet: true });

export default defineConfig((config) => {
  return {
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV),

      // Ensure process.cwd is defined as a function for path-browserify compatibility
      'process.cwd': '() => "/"',
    },
    server: {
      // Warm up frequently used dependencies
      warmup: {
        clientFiles: [
          './app/root.tsx',
          './app/routes/_index.tsx',
          './app/components/chat/Chat.client.tsx',
          './app/components/chat/BaseChat.tsx',
        ],
      },
      // Optimize HMR
      hmr: {
        overlay: true,
      },
    },
    resolve: {
      tsconfigPaths: true,
    },
    build: {
      target: 'esnext',
      // Optimize chunk splitting for better caching
      rollupOptions: {
        output: {
          manualChunks(id) {
            // Inspect the package path, excluding pnpm's peer dependency suffixes.
            const dependency = id.split('/node_modules/').at(-1);

            if (dependency && dependency !== id) {
              if (/^(react|react-dom|react-router)\//.test(dependency)) {
                return 'react-vendor';
              }

              if (/^(?:@ai-sdk\/|ai\/)/.test(dependency)) {
                return 'ai-vendor';
              }

              if (dependency.startsWith('@radix-ui/') || dependency.startsWith('framer-motion/')) {
                return 'ui-vendor';
              }

              if (dependency.startsWith('@codemirror/')) {
                return 'editor';
              }

              if (dependency.startsWith('@xterm/')) {
                return 'terminal';
              }
            }

            return undefined;
          },
        },
      },
      // Increase chunk size warning limit (these are chunked appropriately)
      chunkSizeWarningLimit: 1000,
      // Enable CSS code splitting
      cssCodeSplit: true,
    },
    optimizeDeps: {
      include: rendererPrebundles,
    },
    environments: {
      client: {
        /*
         * React Router reads `build/client/.vite/manifest.json` while bundling the
         * server build. Under `@cloudflare/vite-plugin` the server build runs in
         * parallel with the client build, so the client manifest has to be
         * requested explicitly or React Router fails with ENOENT.
         */
        build: { manifest: true },
      },
    },
    plugins: [
      /*
       * Browser polyfills for `Buffer` / `process` / `global`.
       *
       * This replaces `vite-plugin-node-polyfills`, which cannot be used here: its
       * `config()` hook applies `optimizeDeps` and resolve aliases globally, and
       * under `@cloudflare/vite-plugin` the `ssr` environment is evaluated inside
       * workerd, where the plugin's CommonJS shims fail with
       * `ReferenceError: module is not defined`. Remix v2 never hit this because
       * its (now removed) Cloudflare dev proxy ran the SSR environment in Node.
       *
       * The worker does not need these: `nodejs_compat` in wrangler.jsonc provides
       * the real Node builtins. Only the browser bundle needs shimming, so this is
       * restricted to the client environment.
       *
       * The shims are imported from `vite-plugin-node-polyfills/shims/*` because
       * those are real ESM builds with named exports; the underlying `buffer`
       * package is CommonJS and exposes no named `Buffer` export.
       */
      browserPolyfills(),
      config.mode !== 'test' && cloudflare({ viteEnvironment: { name: 'ssr' } }),
      config.mode !== 'test' && reactRouter(),
      UnoCSS(),
      chrome129IssuePlugin(),
      config.mode === 'production' && optimizeCssModules({ apply: 'build' }),
    ],
    envPrefix: [
      'VITE_',
      'OPENAI_LIKE_API_BASE_URL',
      'OPENAI_LIKE_API_MODELS',
      'OLLAMA_API_BASE_URL',
      'LMSTUDIO_API_BASE_URL',
      'TOGETHER_API_BASE_URL',
    ],

    /*
     * Test configuration lives in vitest.config.ts.
     *
     * It used to live here, which meant the test runner loaded this file and
     * therefore the whole application build - the Cloudflare plugin, the React
     * Router plugin, UnoCSS and the browser-polyfill transform. Those are
     * individually guarded by `config.mode !== 'test'`, but keeping them in one
     * file couples the test environment to the build graph: a plugin added for
     * the app can change how tests behave. Split apart, the runner never reads
     * this file at all.
     */
  };
});

function chrome129IssuePlugin() {
  return {
    name: 'chrome129IssuePlugin',
    configureServer(server: ViteDevServer) {
      server.middlewares.use((req, res, next) => {
        const raw = req.headers['user-agent']?.match(/Chrom(e|ium)\/([0-9]+)\./);

        if (raw) {
          const version = parseInt(raw[2], 10);

          if (version === 129) {
            res.setHeader('content-type', 'text/html');
            res.end(
              '<body><h1>Please use Chrome Canary for testing.</h1><p>Chrome 129 has an issue with JavaScript modules & Vite local development, see <a href="https://github.com/stackblitz/bolt.new/issues/86#issuecomment-2395519258">for more information.</a></p><p><b>Note:</b> This only impacts <u>local development</u>. `pnpm run build` and `pnpm run start` will work fine in this browser.</p></body>',
            );

            return;
          }
        }

        next();
      });
    },
  };
}
