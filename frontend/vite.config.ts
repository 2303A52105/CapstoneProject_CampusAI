import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// Reads VITE_* variables from the repo-root .env as well as frontend/.env.
export default defineConfig(({ mode }) => {
  const root = path.resolve(__dirname, '..');
  const env = { ...loadEnv(mode, root, ''), ...loadEnv(mode, __dirname, '') };
  const backend = env.VITE_BACKEND_URL || 'http://localhost:4000';
  return {
    base: '/CapstoneProject_CampusAI/',
    plugins: [react()],
    envDir: root,
    server: {
      port: 5173,
      proxy: {
        '/api': { target: backend, changeOrigin: true },
        '/socket.io': { target: backend, ws: true, changeOrigin: true },
      },
    },
    build: { chunkSizeWarningLimit: 1500 },
  };
});
