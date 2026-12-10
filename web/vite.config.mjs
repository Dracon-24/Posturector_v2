import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const proxy = { '/api/virtual': process.env.PJT_I_WEB_BACKEND_URL || 'http://127.0.0.1:4300' };

export default defineConfig({
  // Shared source files compile with the web settings when bundled by Vite.
  tsconfig: './tsconfig.json',
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'three-core', test: /three\.core\.js$/ },
            { name: 'three-renderer', test: /three\.module\.js$/ },
          ],
        },
      },
    },
  },
  server: {
    proxy,
    fs: {
      allow: [
        fileURLToPath(new URL('./', import.meta.url)),
        fileURLToPath(new URL('../assets/seated-mannequin/', import.meta.url)),
        fileURLToPath(new URL('../processing/adaptiveThresholdConfig.ts', import.meta.url)),
        ...['protocol', 'recording', 'virtualContract', 'virtualRecording'].map(name => fileURLToPath(new URL(`../backend/src/hardware/${name}.ts`, import.meta.url))),
        ...['hardwareAnalytics', 'hardwareOrientation', 'historyGrouping', 'sessionAnalytics']
          .map(name => fileURLToPath(new URL(`../ui/${name}.ts`, import.meta.url))),
      ],
    },
  },
  preview: { proxy },
});
