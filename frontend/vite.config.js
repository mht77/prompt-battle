import process from 'node:process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const STUDIO_HOST = 'studio.localhost:8000'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  base: "/static/",
  build: {
    rolldownOptions: {
      input: { index: 'index.html', studio: 'studio.html' },
    },
  },
  server: {
    proxy: {
      '/api': {
        target: process.env.STUDIO_API || 'http://127.0.0.1:8000',
        // Django picks the urlconf by Host and checks Origin against it for CSRF.
        headers: { host: STUDIO_HOST, origin: `http://${STUDIO_HOST}` },
      },
    },
  },
})
