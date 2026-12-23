import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The local calculation backend (npm run server) listens on this port.
const backend = { '/api': 'http://127.0.0.1:55554' };

export default defineConfig({
  plugins: [react()],
  server: { port: 55555, proxy: backend },
  preview: { port: 55555, proxy: backend },
});
