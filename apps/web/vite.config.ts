import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const rootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: {
      input: {
        main: resolve(rootDir, 'index.html'),
        shop: resolve(rootDir, 'shop/index.html'),
        buyer: resolve(rootDir, 'buyer/index.html'),
        demo: resolve(rootDir, 'demo/index.html'),
      },
    },
  },
});
