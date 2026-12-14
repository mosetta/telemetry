import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic', tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } },
  test: { include: ['test/**/*.test.{ts,tsx}'], server: { deps: { inline: [/@mosetta\//] } } },
});
