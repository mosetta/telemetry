import { defineConfig } from 'vitest/config';

export default defineConfig({
  esbuild: { jsx: 'automatic', tsconfigRaw: { compilerOptions: { experimentalDecorators: true } } },
  test: { server: { deps: { inline: [/@mosetta\//] } } },
});
