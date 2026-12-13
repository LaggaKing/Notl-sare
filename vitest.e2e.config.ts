import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    globals: false,
    css: true,
    include: ['tests/e2e/**/*.e2e.{ts,tsx}'],
    setupFiles: ['tests/e2e/setup.ts'],
  },
});
