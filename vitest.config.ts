import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test/setup.ts'],
    include: ['**/*.{test,spec}.{ts,tsx}'],
    exclude: ['**/node_modules/**', 'tests/e2e/**'],
    css: false,
    // Forks, not threads: several suites stub browser globals (fetch, navigator, localStorage), and a
    // process boundary keeps those stubs from leaking between files. Threads also failed to start at
    // all on the CI runner with vitest 4 (`Cannot read properties of undefined (reading 'bind')`).
    pool: 'forks',
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@treeline/lora-mesh': path.resolve(__dirname, './packages/lora-mesh/src'),
    },
  },
});
