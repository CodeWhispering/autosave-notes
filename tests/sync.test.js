import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createNotes } from '../server/notes.js';
import { createNotesServer } from '../server/app.js';
import { createSync, NetworkError } from '../src/sync.js';

process.emitWarning = () => {};
let server, base, notes;
let offline = false;
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), raw: m };
};
/** Mesmo contrato da interface: rede fora = NetworkError. */
const api = async (method, path, body) => {
  if (offline) throw new NetworkError('sem conexão');
  const res = await fetch(`${base}/api${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, data: await res.json() };
};
/** Timers manuais: nada roda sozinho; o teste manda rodar. */
const manualTimers = () => {
  const q = new Map();
  let n = 0;
  return { setTimeout: (fn) => (q.set(++n, fn), n), clearTimeout: (id) => q.delete(id), run: async () => { const fns = [...q.values()]; q.clear(); for (const f of fns) await f(); }, size: () => q.size };
};
let seq = 0;
const device = () => {
  const timers = manualTimers();
  const storage = memoryStorage();
  const s = createSync({ api, storage, timers, newId: () => `nota-teste-${String(++seq).padStart(4, '0')}` });
  return { s, timers, storage };
};

beforeAll(async () => {
  notes = createNotes(':memory:');
  server = createNotesServer({ notes, rateLimit: { limit: 100_000, windowMs: 60_000 } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => (offline = false));

describe('sincronização', () => {
  it('nota criada aqui vai para o servidor; outro aparelho recebe', async () => {
    const a = device();
    await a.s.sync();
    const n = a.s.create({ title: 'Mercado', body: 'leite' });
    expect(a.s.pendingCount).toBe(1);
    await a.timers.run();
    expect([a.s.get(n.id).version, a.s.get(n.id).dirty, a.s.pendingCount]).toEqual([1, false, 0]);
    const b = device();
    await b.s.sync();
    expect(b.s.get(n.id).body).toBe('leite');
  });

  it('sem conexão: guarda no aparelho, tenta de novo e envia quando volta', async () => {
    const a = device();
    await a.s.sync();
    const n = a.s.create({ body: 'rascunho' });
    await a.timers.run();
    offline = true;
    a.s.edit(n.id, { body: 'rascunho escrito no metrô' });
    await a.timers.run();
    expect([a.s.online, a.s.pendingCount]).toEqual([false, 1]);
    expect(JSON.parse(a.storage.getItem('notas:v1')).notes.find((x) => x.id === n.id).body).toBe('rascunho escrito no metrô');
    // a aba fecha e abre de novo, ainda sem conexão: o texto continua lá
    const again = createSync({ api, storage: a.storage, timers: manualTimers(), newId: () => 'x' });
    again.load();
    expect(again.get(n.id)).toMatchObject({ body: 'rascunho escrito no metrô', dirty: true });
    offline = false;
    await a.timers.run(); // nova tentativa agendada
    expect([a.s.online, a.s.pendingCount]).toEqual([true, 0]);
    expect(notes.get(n.id).body).toBe('rascunho escrito no metrô');
  });

  it('edições em linhas diferentes, em dois aparelhos, se juntam sozinhas', async () => {
    const a = device();
    const n = a.s.create({ title: 'Lista', body: 'café\npão\nfrutas' });
    await a.timers.run();
    const b = device();
    await b.s.sync();
    b.s.edit(n.id, { body: 'café (2 pacotes)\npão\nfrutas' });
    await b.timers.run();
    a.s.edit(n.id, { body: 'café\npão\nfrutas\nsabão' });
    await a.timers.run(); // 409 → junta
    expect(a.s.events.some((e) => e.type === 'merged')).toBe(true);
    await a.timers.run(); // envia o texto juntado
    expect(notes.get(n.id).body).toBe('café (2 pacotes)\npão\nfrutas\nsabão');
    expect(a.s.get(n.id)).toMatchObject({ dirty: false, body: 'café (2 pacotes)\npão\nfrutas\nsabão' });
  });

  it('mesma linha mudada nos dois: conflito; "ficar com a minha" grava e guarda a outra no histórico', async () => {
    const a = device();
    const n = a.s.create({ body: 'Dia 3 — praia' });
    await a.timers.run();
    const b = device();
    await b.s.sync();
    b.s.edit(n.id, { body: 'Dia 3 — aeroporto' });
    await b.timers.run();
    a.s.edit(n.id, { body: 'Dia 3 — trilha' });
    await a.timers.run();
    expect(a.s.get(n.id).conflict.server.body).toBe('Dia 3 — aeroporto');
    expect(a.s.pendingCount).toBe(0); // não insiste enquanto a pessoa não decide
    await a.s.resolve(n.id, 'mine');
    expect(a.s.get(n.id)).toMatchObject({ conflict: null, dirty: false, body: 'Dia 3 — trilha' });
    expect(notes.get(n.id).body).toBe('Dia 3 — trilha');
    const hist = notes.versions(n.id);
    expect(notes.version(n.id, hist[0].id)).toMatchObject({ body: 'Dia 3 — aeroporto', reason: 'conflito' });
  });

  it('"manter as duas" adota a do servidor e cria uma cópia com a deste aparelho', async () => {
    const a = device();
    const n = a.s.create({ title: 'Plano', body: 'A' });
    await a.timers.run();
    const b = device();
    await b.s.sync();
    b.s.edit(n.id, { body: 'B' });
    await b.timers.run();
    a.s.edit(n.id, { body: 'C' });
    await a.timers.run();
    await a.s.resolve(n.id, 'both');
    expect(a.s.get(n.id).body).toBe('B');
    const copy = a.s.all().find((x) => x.title === 'Plano (cópia deste aparelho)');
    expect(copy.body).toBe('C');
    expect(notes.get(copy.id).body).toBe('C');
  });

  it('nota apagada em outro lugar enquanto editava: oferece restaurar com as alterações', async () => {
    const a = device();
    const n = a.s.create({ body: 'texto' });
    await a.timers.run();
    notes.trash(n.id);
    a.s.edit(n.id, { body: 'texto editado' });
    await a.timers.run();
    expect(a.s.get(n.id).conflict.kind).toBe('deleted');
    await a.s.resolve(n.id, 'mine');
    expect(notes.get(n.id)).toMatchObject({ deletedAt: null, body: 'texto editado' });
  });

  it('lixeira: apagar e restaurar; criar e apagar sem conexão nunca chega ao servidor', async () => {
    const a = device();
    const n = a.s.create({ body: 'vai e volta' });
    await a.timers.run();
    a.s.trash(n.id);
    await a.timers.run();
    expect(notes.get(n.id).deletedAt).not.toBeNull();
    await a.s.restore(n.id);
    expect(notes.get(n.id).deletedAt).toBeNull();
    offline = true;
    const tmp = a.s.create({ body: 'efêmera' });
    a.s.trash(tmp.id);
    offline = false;
    await a.timers.run();
    expect(a.s.get(tmp.id)).toBeUndefined();
    expect(() => notes.get(tmp.id)).toThrow();
  });

  it('outra aba: adota o que é mais novo, sem perder o que esta aba não enviou', () => {
    const a = device();
    const one = a.s.create({ body: 'um' });
    const two = a.s.create({ body: 'dois' });
    const tab = JSON.parse(a.storage.getItem('notas:v1'));
    tab.notes.find((x) => x.id === one.id).version = 5;
    tab.notes.find((x) => x.id === one.id).body = 'um (da outra aba)';
    tab.notes.find((x) => x.id === two.id).body = 'dois (velho)';
    a.s.edit(two.id, { body: 'dois (editado aqui)' });
    a.s.absorb(JSON.stringify(tab));
    expect([a.s.get(one.id).body, a.s.get(two.id).body]).toEqual(['um (da outra aba)', 'dois (editado aqui)']);
  });
});
