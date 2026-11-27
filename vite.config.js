import { defineConfig } from 'vite';

// O HMR do dev server precisa de ws://localhost na CSP; o build de produção não.
const stripDevCspSources = {
  name: 'strip-dev-csp-sources',
  apply: 'build',
  transformIndexHtml: html => html.replace(' ws://localhost:* ws://127.0.0.1:*', ''),
};

export default defineConfig({
  base: './',
  plugins: [stripDevCspSources],
  build: {
    target: 'es2020',
  },
});
