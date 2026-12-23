import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The local calculation backend (npm run server) listens on this port.
const backend = {
  '/api': 'http://127.0.0.1:55554',
  '/mcp': 'http://127.0.0.1:55554',
};

const host = process.env.HOST || true;

// Example directories exist on disk under examples/<name>, so direct browser navigation to /examples/<name>
// must fall back to the SPA entry instead of letting static middleware treat the folder as a directory request.
const EXAMPLE_ROUTE_RE = /^\/examples\/[^/.]+\/?$/;

function exampleSpaFallback(): Plugin {
  const rewrite = (middlewares: { use: (fn: (req: { method?: string; url?: string }, _res: unknown, next: () => void) => void) => void }) => {
    middlewares.use((req, _res, next) => {
      if (req.method === 'GET' && req.url) {
        const q = req.url.indexOf('?');
        const pathname = q >= 0 ? req.url.slice(0, q) : req.url;
        if (EXAMPLE_ROUTE_RE.test(pathname)) {
          req.url = q >= 0 ? `/${req.url.slice(q)}` : '/';
        }
      }
      next();
    });
  };
  return {
    name: 'example-spa-fallback',
    configureServer(server) {
      rewrite(server.middlewares);
    },
    configurePreviewServer(server) {
      rewrite(server.middlewares);
    },
  };
}

export default defineConfig({
  plugins: [exampleSpaFallback(), react()],
  server: { host, port: 55555, proxy: backend },
  preview: { host, port: 55555, proxy: backend },
});
