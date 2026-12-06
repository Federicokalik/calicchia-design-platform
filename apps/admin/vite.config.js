import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
var __dirname = path.dirname(fileURLToPath(import.meta.url));
/**
 * Code splitting (fase 8). Le pagine sono `React.lazy` (App.tsx) e Rollup
 * divide da solo le librerie: recharts, Excalidraw, xyflow/elkjs, tiptap,
 * FullCalendar, react-markdown e cmdk arrivano solo con le pagine (o i
 * pannelli) che le usano.
 *
 * Gruppi a mano solo per la base di ogni pagina: React con il router e
 * react-query, in chunk stabili tra un deploy e l'altro. Un gruppo a mano si
 * porta dentro anche le dipendenze non assegnate altrove: prima `dataViz`
 * univa react-query e recharts (recharts sempre caricato all'avvio) e
 * `diagrams` univa Excalidraw, xyflow ed elkjs (precaricati anche loro); un
 * gruppo per recharts si prendeva `clsx`, che serve a ogni pagina.
 */
var BASE_CHUNKS = [
    ['react', /\/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//],
    ['react-query', /\/node_modules\/@tanstack\/(react-query|query-core)\//],
];
function baseChunk(id) {
    var _a;
    return (_a = BASE_CHUNKS.find(function (_a) {
        var pattern = _a[1];
        return pattern.test(id);
    })) === null || _a === void 0 ? void 0 : _a[0];
}
/** Nomi leggibili per i chunk condivisi delle librerie pesanti (solo il nome del file). */
var LIBRARY_NAMES = [
    ['recharts', /\/node_modules\/recharts\//],
    ['xyflow', /\/node_modules\/@xyflow\/react\//],
    ['elkjs', /\/node_modules\/elkjs\//],
    ['tiptap', /\/node_modules\/@tiptap\/core\//],
    ['fullcalendar', /\/node_modules\/@fullcalendar\/core\//],
    ['markdown', /\/node_modules\/react-markdown\//],
    ['cmdk', /\/node_modules\/cmdk\//],
];
function chunkFileName(chunk) {
    // Solo i chunk condivisi: quelli delle pagine tengono il nome della pagina.
    if (!chunk.isDynamicEntry) {
        var lib = LIBRARY_NAMES.find(function (_a) {
            var pattern = _a[1];
            return chunk.moduleIds.some(function (id) { return pattern.test(id); });
        });
        if (lib)
            return "assets/".concat(lib[0], "-[hash].js");
    }
    return 'assets/[name]-[hash].js';
}
export default defineConfig({
    plugins: [react()],
    root: __dirname,
    envDir: path.resolve(__dirname, '../..'), // Root monorepo .env (unico .env globale)
    // VITE_/PUBLIC_ for legacy admin vars; NEXT_PUBLIC_ so the admin can read the
    // same client-side keys as sito-v3 from the single root .env (e.g. Turnstile).
    envPrefix: ['VITE_', 'PUBLIC_', 'NEXT_PUBLIC_'],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
            // elkjs/lib/elk.bundled.js fa require('web-worker') come fallback Node.
            // Vite a volte lo lascia come bare specifier nel bundle finale, anche
            // se `web-worker` e' installato: cache non-deterministica + `exports`
            // del pacchetto un po' ambigui. Aliasandolo a uno stub locale, la
            // risoluzione e' deterministica e l'errore runtime sparisce.
            'web-worker': path.resolve(__dirname, './src/lib/web-worker-stub.ts'),
        },
    },
    server: {
        port: 5173,
        proxy: {
            '^/api/.*': {
                target: 'http://127.0.0.1:3001',
                changeOrigin: true,
                rewrite: function (path) { return path; },
            },
        },
    },
    build: {
        outDir: 'dist',
        // Il bundle di avvio è ~0,8 MB (entry + React + react-query); oltre 1 MB
        // ci sono solo Excalidraw (editor, font, sottoinsieme dei font: 1,8 MB) ed
        // elkjs della mappa mentale, scaricati aprendo quelle pagine. Prima 5000.
        chunkSizeWarningLimit: 2000,
        rollupOptions: {
            output: {
                manualChunks: baseChunk,
                chunkFileNames: chunkFileName,
            },
        },
    },
});
