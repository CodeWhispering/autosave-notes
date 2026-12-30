// Servidor para os testes de interface: banco em memória com as notas de exemplo.
process.emitWarning = () => {};
const { createNotes } = await import('../../server/notes.js');
const { createNotesServer } = await import('../../server/app.js');
const { seed } = await import('../../scripts/exemplos.mjs');

const clock = { now: null };
const notes = createNotes(':memory:', { now: () => clock.now ?? new Date() });
seed(notes, clock);
const server = createNotesServer({ notes, rateLimit: { limit: 10_000, windowMs: 60_000 } });
server.listen(0, '127.0.0.1', () => console.log(`PORT=${server.address().port}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
