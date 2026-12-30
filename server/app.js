/**
 * API das notas. Com API_KEY definida, toda rota exige o cabeçalho X-Api-Key.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, createHttpServer, createRouter, readJson, sendJson } from './http.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();

export function createNotesServer({ notes, apiKey = '', staticDir = null, corsOrigins = [], rateLimit = { limit: 1200, windowMs: 60_000 } }) {
  const expected = apiKey ? digest(apiKey) : null;
  const guard = (handler) => async (ctx) => {
    if (expected) {
      const given = ctx.req.headers['x-api-key'];
      if (!given) throw new HttpError(401, 'missing_key', 'Informe a chave de acesso (cabeçalho X-Api-Key).');
      if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave de acesso inválida.');
    }
    return handler(ctx);
  };
  const json = (status, fn) => guard(async (ctx) => sendJson(ctx.res, status, await fn(ctx)));
  // corpo maior que o limite da nota (texto + título + JSON)
  const body = (req) => readJson(req, { limit: notes.LIMITS.body * 4 + 8192 });

  const router = createRouter()
    .get('/api/config', json(200, () => ({ limits: notes.LIMITS, keyRequired: Boolean(expected) })))
    .get(
      '/api/notas',
      json(200, ({ query }) => {
        const since = query.get('desde');
        if (since && Number.isNaN(Date.parse(since))) throw new HttpError(400, 'invalid_parameter', '"desde" deve ser uma data ISO.');
        return notes.list({ since });
      }),
    )
    .get('/api/notas/:id', json(200, ({ params }) => notes.get(params.id)))
    .put(
      '/api/notas/:id',
      guard(async ({ req, res, params }) => {
        const b = await body(req);
        const { note, created } = notes.save(params.id, { title: b.title, body: b.body, baseVersion: b.baseVersion });
        sendJson(res, created ? 201 : 200, note);
      }),
    )
    .put('/api/notas/:id/sobrescrever', json(200, async ({ req, params }) => notes.overwrite(params.id, await body(req))))
    .delete('/api/notas/:id', json(200, ({ params }) => notes.trash(params.id)))
    .post('/api/notas/:id/restaurar', json(200, ({ params }) => notes.restore(params.id)))
    .delete('/api/notas/:id/definitivo', json(200, ({ params }) => notes.purge(params.id)))
    .get('/api/notas/:id/versoes', json(200, ({ params }) => notes.versions(params.id)))
    .get('/api/notas/:id/versoes/:v', json(200, ({ params }) => notes.version(params.id, params.v)))
    .post('/api/notas/:id/versoes/:v/restaurar', json(200, ({ params }) => notes.restoreVersion(params.id, params.v)));

  return createHttpServer({ router, staticDir, corsOrigins, rateLimit });
}
