/// <reference types="vitest" />
import { defineConfig } from 'vite'
import { readFileSync } from 'fs'
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const { version } = JSON.parse(readFileSync('./package.json', 'utf-8'));
const isBeta = process.env.VITE_BETA === 'true';

// Ce build est-il servi par le BFF, donc adossé à des comptes ?
//
// Défaut `false`, et c'est délibéré : une variable oubliée doit produire une
// application ouverte, pas une application qui enferme son utilisateur dehors.
// Seul le Dockerfile — le seul chemin de build dont la sortie est servie par le
// BFF — la met à `true`. Un build FTP vers l'hébergement statique, qui n'a aucun
// backend à interroger, reste ainsi utilisable hors ligne sans appairage.
const authRequired = process.env.VITE_AUTH_REQUIRED === 'true';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/**/*.svg'],
      manifest: {
        name: isBeta ? 'Tiktaalik BETA — Sketchpad' : 'Tiktaalik — Sketchpad',
        short_name: isBeta ? 'Tiktaalik β' : 'Tiktaalik',
        description: 'Application de dessin mobile-first',
        theme_color: '#1a1a2e',
        background_color: '#1a1a2e',
        display: 'standalone',
        orientation: 'portrait',
        start_url: '/',
        icons: [
          {
            src: '/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: '/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        // ⚠️ Sans cette liste, le service worker répondrait `index.html` depuis
        // le cache aux navigations vers /auth/* et /api/* : la connexion
        // paraîtrait « ne rien faire » en PWA installée, alors qu'elle marche
        // en onglet normal. Le symptôme ne désigne pas sa cause — le SW n'est
        // actif qu'après installation.
        navigateFallbackDenylist: [/^\/auth\//, /^\/api\//],
      },
    }),
  ],
  // En dev, le front est servi par Vite (5173) et l'API par le BFF (3000). Le proxy
  // ramène les deux sur une origine unique, comme en prod où Fastify sert dist/ —
  // sans quoi le cookie de session de la phase 2 deviendrait cross-site en dev
  // uniquement, et on déboguerait un problème qui n'existe pas en production.
  // Conséquence : la redirect URI de dev est celle de Vite, http://localhost:5173/auth/callback.
  server: {
    proxy: {
      '/api': { target: 'http://localhost:3000', changeOrigin: false },
      '/auth': { target: 'http://localhost:3000', changeOrigin: false },
    },
  },
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __BUILD_TIME__: JSON.stringify(new Date().toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })),
    __IS_BETA__: JSON.stringify(isBeta),
    __AUTH_REQUIRED__: JSON.stringify(authRequired),
  },
  build: {
    target: 'es2018',
    outDir: 'dist',
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom'],
          'vendor-konva': ['konva', 'react-konva'],
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    // Globs récursifs : 'node_modules' seul ne matchait que celui de la racine et
    // laissait Vitest explorer server/node_modules. `server/**` exclut le BFF, qui
    // a sa propre chaîne de test côté Node.
    exclude: ['**/node_modules/**', 'tests/**', 'server/**'],
  },
})