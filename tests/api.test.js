import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNotes } from '../server/notes.js';
import { createNotesServer } from '../server/app.js';

process.emitWarning = () => {};
const KEY = 'chave-de-teste-notas-01';
let server, base;
const call = async (method, path, { body, key = KEY } = {}) => {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};
beforeAll(async () => {
  server = createNotesServer({ notes: createNotes(':memory:'), apiKey: KEY, rateLimit: { limit: 10_000, windowMs: 60_000 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

describe('API', () => {
  it('exige a chave', async () => {
    expect((await call('GET', '/api/notas', { key: '' })).status).toBe(401);
    expect((await call('GET', '/api/config')).body.keyRequired).toBe(true);
  });

  it('PUT cria (201), atualiza (200) e recusa versão velha (409 com a nota atual)', async () => {
    const id = 'f47ac10b-58cc-4372-a567-0e02b2c3d479';
    expect((await call('PUT', `/api/notas/${id}`, { body: { title: 'A', body: 'um', baseVersion: 0 } })).status).toBe(201);
    expect((await call('PUT', `/api/notas/${id}`, { body: { title: 'A', body: 'dois', baseVersion: 1 } })).body.version).toBe(2);
    const stale = await call('PUT', `/api/notas/${id}`, { body: { title: 'A', body: 'velha', baseVersion: 1 } });
    expect([stale.status, stale.body.error.details.note.body]).toEqual([409, 'dois']);
    const forced = await call('PUT', `/api/notas/${id}/sobrescrever`, { body: { title: 'A', body: 'minha' } });
    expect(forced.body).toMatchObject({ body: 'minha', version: 3 });
    expect((await call('GET', `/api/notas/${id}/versoes`)).body[0]).toMatchObject({ reason: 'conflito', version: 2 });
  });

  it('"desde" inválido dá 400; id inválido dá 400; nota inexistente dá 404', async () => {
    expect((await call('GET', '/api/notas?desde=ontem')).status).toBe(400);
    expect((await call('PUT', '/api/notas/x', { body: { baseVersion: 0 } })).body.error.code).toBe('invalid_id');
    expect((await call('GET', '/api/notas/nao-existe-123')).status).toBe(404);
  });

  it('lixeira e restauração pela API', async () => {
    const id = 'nota-lixeira-0001';
    await call('PUT', `/api/notas/${id}`, { body: { body: 'tchau', baseVersion: 0 } });
    expect((await call('DELETE', `/api/notas/${id}`)).body.deletedAt).not.toBeNull();
    expect((await call('POST', `/api/notas/${id}/restaurar`)).body.deletedAt).toBeNull();
    expect((await call('DELETE', `/api/notas/${id}/definitivo`)).body.error.code).toBe('not_in_trash');
  });
});
