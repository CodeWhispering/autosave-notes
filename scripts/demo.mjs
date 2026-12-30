// Demonstração: banco em memória com notas de exemplo. npm run build && npm run demo
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { createNotes } = await import('../server/notes.js');
const { createNotesServer } = await import('../server/app.js');
const { seed } = await import('./exemplos.mjs');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--porta');
const port = Number(i >= 0 ? process.argv[i + 1] : 3044);
const clock = { now: null };
const notes = createNotes(':memory:', { now: () => clock.now ?? new Date() });
const ids = seed(notes, clock);
const dist = resolve(root, 'dist');
const server = createNotesServer({ notes, staticDir: existsSync(dist) ? dist : null, rateLimit: { limit: 5000, windowMs: 60_000 } });
server.listen(port, '127.0.0.1', () => {
  console.log(`Demonstração em http://127.0.0.1:${port} — notas de exemplo, apagadas ao sair`);
  console.log('Abra em duas abas e edite a mesma nota para ver a mesclagem e o conflito.');
  process.send?.({ ready: true, port, ids });
});
const stop = () => server.close(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
