import { defineConfig } from 'vite';

export default defineConfig({
  base: '/portfolio/numbrix/',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
