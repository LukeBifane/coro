import { defineConfig } from 'vite';
// base relativa: la stessa build gira nell'app e su un sito qualsiasi
export default defineConfig({ base: './', build: { target: 'es2020' } });
