import { defineConfig } from 'vite';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [{
    name: 'autark-duckdb-assets',
    apply: 'build',
    async generateBundle() {
      // The bundled autk-db resolves these files beside its JS on localhost. They are runtime assets, not imports Vite sees.
      for (const name of ['duckdb-eh.wasm', 'duckdb-mvp.wasm', 'duckdb-browser-eh.worker.js', 'duckdb-browser-mvp.worker.js']) {
        this.emitFile({ type: 'asset', fileName: `assets/${name}`, source: await readFile(resolve('node_modules/@urban-toolkit/autk-db/dist', name)) });
      }
    },
  }],
  // autk-db must stay out of Vite's dependency pre-bundling: it loads its DuckDB worker and wasm files as `?url`
  // assets, and pre-bundling breaks those paths ("error in duckdb worker"). Its own dependencies still need
  // pre-bundling, because some are CommonJS, which a browser cannot import as served.
  optimizeDeps: { exclude: ['@urban-toolkit/autk-db'], include: ['@urban-toolkit/autk-db > @turf/turf', '@urban-toolkit/autk-db > geotiff > lerc'] },
});
