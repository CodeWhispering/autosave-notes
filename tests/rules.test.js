import { beforeEach, describe, expect, it } from 'vitest';
import { changeSummary, diffLines, merge3 } from '../server/shared/merge.js';
import { createNotes } from '../server/notes.js';
import { IDS, seed } from '../scripts/exemplos.mjs';

process.emitWarning = () => {};
let clock, notes;
const at = (iso) => (clock.now = new Date(iso));
const err = (fn) => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error('não lançou');
};
const ID = 'nota-de-teste-01';
beforeEach(() => {
  clock = { now: new Date('2026-12-10T13:00:00Z') };
  notes = createNotes(':memory:', { now: () => clock.now });
});

describe('mesclagem de três vias', () => {
  const base = 'a\nb\nc\nd\ne';
  it('mudanças em linhas diferentes entram as duas', () => {
    expect(merge3(base, 'a\nB\nc\nd\ne', 'a\nb\nc\nD\ne')).toEqual({ clean: true, text: 'a\nB\nc\nD\ne', conflicts: 0 });
    expect(merge3(base, 'novo\na\nb\nc\nd\ne', 'a\nb\nc\nd\ne\nfim').text).toBe('novo\na\nb\nc\nd\ne\nfim');
    expect(merge3(base, 'a\nb\nd\ne', 'a\nb\nc\nd\ne\nf').text).toBe('a\nb\nd\ne\nf');
  });
  it('a mesma mudança dos dois lados não é conflito', () => {
    expect(merge3(base, 'a\nX\nc\nd\ne', 'a\nX\nc\nd\ne').clean).toBe(true);
    expect(merge3(base, 'a\nX\nc\nd\nE', 'a\nX\nc\nd\ne').text).toBe('a\nX\nc\nd\nE');
  });
  it('mesmo trecho mudado de jeitos diferentes é conflito (marcado)', () => {
    const r = merge3(base, 'a\nX\nc\nd\ne', 'a\nY\nc\nd\ne');
    expect([r.clean, r.conflicts]).toEqual([false, 1]);
    expect(r.text).toBe('a\n<<<<<<< minha versão\nX\n=======\nY\n>>>>>>> outra versão\nc\nd\ne');
    expect(merge3(base, base + '\nfim1', base + '\nfim2').clean).toBe(false);
  });
  it('diferença linha a linha e resumo', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { op: 'equal', lines: ['a'] },
      { op: 'del', lines: ['b'] },
      { op: 'add', lines: ['x'] },
      { op: 'equal', lines: ['c'] },
    ]);
    expect(changeSummary('a\nb', 'a\nc\nd')).toEqual({ added: 2, removed: 1 });
  });
});

describe('notas no servidor', () => {
  it('cria com versão 0 e atualiza com a versão certa; versão velha dá 409 com a nota atual', () => {
    expect(notes.save(ID, { title: 'T', body: 'um', baseVersion: 0 })).toMatchObject({ created: true, note: { version: 1 } });
    expect(notes.save(ID, { title: 'T', body: 'dois', baseVersion: 1 }).note.version).toBe(2);
    const e = err(() => notes.save(ID, { title: 'T', body: 'atrasada', baseVersion: 1 }));
    expect([e.status, e.code, e.details.note.body]).toEqual([409, 'version_conflict', 'dois']);
    expect(notes.save(ID, { title: 'T', body: 'dois', baseVersion: 2 }).note.version).toBe(2); // sem mudança, sem versão nova
    expect(err(() => notes.save('curto', { baseVersion: 0 })).code).toBe('invalid_id');
    expect(err(() => notes.save(ID, { body: 'x'.repeat(200_001), baseVersion: 2 })).details.body).toBeTruthy();
    expect(err(() => notes.save(ID, { body: 'x' })).details.baseVersion).toBeTruthy();
  });

  it('histórico: foto depois de 5 min parada, poda em 50, restaurar guarda o texto atual', () => {
    notes.save(ID, { body: 'v1', baseVersion: 0 });
    at('2026-12-10T13:01:00Z');
    notes.save(ID, { body: 'v2', baseVersion: 1 });
    expect(notes.versions(ID)).toHaveLength(0);
    at('2026-12-10T13:10:00Z');
    notes.save(ID, { body: 'v3', baseVersion: 2 });
    const [snap] = notes.versions(ID);
    expect(notes.version(ID, snap.id)).toMatchObject({ body: 'v2', reason: 'pausa' });
    const restored = notes.restoreVersion(ID, snap.id);
    expect([restored.body, notes.versions(ID)[0].reason]).toEqual(['v2', 'restauração']);
    for (let i = 0; i < 60; i += 1) {
      at(new Date(Date.parse('2026-12-11T00:00:00Z') + i * 600_000).toISOString());
      const cur = notes.get(ID);
      notes.save(ID, { body: `texto ${i}`, baseVersion: cur.version });
    }
    expect(notes.versions(ID)).toHaveLength(50);
  });

  it('lixeira: editar nota apagada dá 409; apagar de vez só da lixeira; some depois de 30 dias', () => {
    notes.save(ID, { body: 'oi', baseVersion: 0 });
    expect(err(() => notes.purge(ID)).code).toBe('not_in_trash');
    const t = notes.trash(ID);
    expect(err(() => notes.save(ID, { body: 'tarde', baseVersion: t.version })).code).toBe('deleted');
    expect(notes.restore(ID).deletedAt).toBeNull();
    notes.trash(ID);
    at('2027-01-12T13:00:00Z');
    expect(notes.list().notes).toHaveLength(0);
  });

  it('lista só o que mudou desde uma data, inclusive o que foi para a lixeira', () => {
    notes.save(ID, { body: 'a', baseVersion: 0 });
    at('2026-12-10T14:00:00Z');
    const since = clock.now.toISOString();
    at('2026-12-10T14:05:00Z');
    notes.save('outra-nota-02', { body: 'b', baseVersion: 0 });
    notes.trash(ID);
    const r = notes.list({ since });
    expect(r.notes.map((n) => [n.id, Boolean(n.deletedAt)])).toEqual([
      [ID, true],
      ['outra-nota-02', false],
    ].sort());
    expect(r.serverTime).toBe('2026-12-10T14:05:00.000Z');
  });

  it('dados de exemplo têm histórico de verdade', () => {
    const c = { now: null };
    const demo = createNotes(':memory:', { now: () => c.now ?? new Date('2026-12-10T13:00:00Z') });
    seed(demo, c, new Date('2026-12-10T13:00:00Z'));
    expect(demo.versions(IDS.reuniao).map((v) => v.reason)).toEqual(['pausa', 'pausa', 'pausa']);
    expect(demo.get(IDS.antiga).deletedAt).not.toBeNull();
  });
});
