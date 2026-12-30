/**
 * Notas com salvamento automático e controle de versão.
 *
 * - O id da nota é criado no navegador (UUID), então dá para criar notas sem conexão:
 *   o primeiro PUT cria a nota no servidor.
 * - Cada gravação informa a versão em que a edição se baseou (`baseVersion`). Se o
 *   servidor já estiver numa versão mais nova (outra aba ou aparelho salvou antes),
 *   responde 409 com a versão atual — nada é sobrescrito sem querer.
 * - Histórico: guarda uma foto do texto anterior quando a nota fica 5 min sem ser editada,
 *   antes de restaurar uma versão e antes de "manter a minha" num conflito (até 50 fotos).
 * - Lixeira: apagar move para a lixeira; depois de 30 dias a nota é removida de vez.
 */
import { openDatabase, transaction } from './db.js';
import { HttpError } from './http.js';

export const LIMITS = { title: 200, body: 200_000, versions: 50, trashDays: 30, sessionGapMinutes: 5 };
const ID = /^[A-Za-z0-9_-]{8,64}$/;

const MIGRATIONS = [
  `CREATE TABLE notes (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL DEFAULT '',
     body TEXT NOT NULL DEFAULT '',
     version INTEGER NOT NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     deleted_at TEXT
   );
   CREATE INDEX notes_updated ON notes(updated_at);
   CREATE TABLE versions (
     id INTEGER PRIMARY KEY,
     note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
     version INTEGER NOT NULL,
     title TEXT NOT NULL,
     body TEXT NOT NULL,
     saved_at TEXT NOT NULL,
     reason TEXT NOT NULL
   );
   CREATE INDEX versions_note ON versions(note_id, id);`,
];

const toNote = (r) => r && { id: r.id, title: r.title, body: r.body, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at, deletedAt: r.deleted_at };

export function createNotes(file = ':memory:', { now = () => new Date() } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const iso = () => now().toISOString();
  const row = (id) => db.prepare('SELECT * FROM notes WHERE id = ?').get(String(id));
  const need = (id) => {
    const r = row(id);
    if (!r) throw new HttpError(404, 'not_found', 'Nota não encontrada.');
    return r;
  };

  /** Foto do texto atual no histórico (e poda as mais antigas). */
  const snapshot = (r, reason) => {
    if (!r.body && !r.title) return;
    db.prepare('INSERT INTO versions (note_id, version, title, body, saved_at, reason) VALUES (?,?,?,?,?,?)').run(r.id, r.version, r.title, r.body, r.updated_at, reason);
    const extra = db.prepare('SELECT COUNT(*) AS n FROM versions WHERE note_id = ?').get(r.id).n - LIMITS.versions;
    if (extra > 0) db.prepare('DELETE FROM versions WHERE id IN (SELECT id FROM versions WHERE note_id = ? ORDER BY id LIMIT ?)').run(r.id, extra);
  };

  const validate = ({ title, body }) => {
    const d = {};
    if (title !== undefined && typeof title !== 'string') d.title = 'Título inválido.';
    else if ((title ?? '').length > LIMITS.title) d.title = `Até ${LIMITS.title} caracteres.`;
    if (body !== undefined && typeof body !== 'string') d.body = 'Texto inválido.';
    else if ((body ?? '').length > LIMITS.body) d.body = `A nota passa de ${LIMITS.body.toLocaleString('pt-BR')} caracteres.`;
    if (Object.keys(d).length) throw new HttpError(422, 'validation_failed', Object.values(d).join(' '), d);
  };

  const purgeTrash = () => {
    const limit = new Date(now().getTime() - LIMITS.trashDays * 86_400_000).toISOString();
    db.prepare('DELETE FROM notes WHERE deleted_at IS NOT NULL AND deleted_at < ?').run(limit);
  };

  return {
    LIMITS,

    /** Todas as notas (ou as que mudaram desde `since`), inclusive as da lixeira. */
    list({ since = null } = {}) {
      purgeTrash();
      const rows = since ? db.prepare('SELECT * FROM notes WHERE updated_at > ? ORDER BY updated_at').all(String(since)) : db.prepare('SELECT * FROM notes ORDER BY updated_at DESC').all();
      return { notes: rows.map(toNote), serverTime: iso() };
    },

    get: (id) => toNote(need(id)),

    /**
     * Cria ou atualiza. `baseVersion` = versão em que a edição se baseou (0 para nota nova).
     * Devolve { note, created }. 409 `version_conflict` traz a nota atual em details.note.
     */
    save(id, { title = '', body = '', baseVersion } = {}) {
      if (!ID.test(String(id))) throw new HttpError(400, 'invalid_id', 'Identificador de nota inválido.');
      validate({ title, body });
      const base = Number(baseVersion);
      if (!Number.isInteger(base) || base < 0) throw new HttpError(422, 'validation_failed', 'Informe a versão de origem (baseVersion).', { baseVersion: 'Número inteiro.' });
      return transaction(db, () => {
        const r = row(id);
        const at = iso();
        if (!r) {
          if (base !== 0) throw new HttpError(409, 'version_conflict', 'Esta nota não existe mais no servidor.', { note: null });
          db.prepare('INSERT INTO notes (id, title, body, version, created_at, updated_at) VALUES (?,?,?,?,?,?)').run(id, title, body, 1, at, at);
          return { note: toNote(row(id)), created: true };
        }
        if (r.deleted_at) throw new HttpError(409, 'deleted', 'Esta nota foi para a lixeira em outro lugar.', { note: toNote(r) });
        if (base !== r.version) throw new HttpError(409, 'version_conflict', 'A nota foi alterada em outro lugar.', { note: toNote(r) });
        if (r.title === title && r.body === body) return { note: toNote(r), created: false };
        // pausa longa desde a última edição: o texto anterior vira um ponto do histórico
        if (now().getTime() - Date.parse(r.updated_at) >= LIMITS.sessionGapMinutes * 60_000) snapshot(r, 'pausa');
        db.prepare('UPDATE notes SET title = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?').run(title, body, at, id);
        return { note: toNote(row(id)), created: false };
      });
    },

    /**
     * Grava por cima da versão do servidor (escolha "manter a minha" num conflito).
     * A versão que estava lá vai para o histórico antes, então nada se perde.
     */
    overwrite(id, { title = '', body = '' } = {}) {
      validate({ title, body });
      return transaction(db, () => {
        const r = need(id);
        if (r.deleted_at) throw new HttpError(409, 'deleted', 'Esta nota está na lixeira.', { note: toNote(r) });
        snapshot(r, 'conflito');
        db.prepare('UPDATE notes SET title = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?').run(title, body, iso(), id);
        return toNote(row(id));
      });
    },

    trash(id) {
      const r = need(id);
      if (r.deleted_at) return toNote(r);
      db.prepare('UPDATE notes SET deleted_at = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(iso(), iso(), r.id);
      return toNote(row(r.id));
    },
    restore(id) {
      const r = need(id);
      if (!r.deleted_at) return toNote(r);
      db.prepare('UPDATE notes SET deleted_at = NULL, updated_at = ?, version = version + 1 WHERE id = ?').run(iso(), r.id);
      return toNote(row(r.id));
    },
    /** Só apaga de vez o que está na lixeira. */
    purge(id) {
      const r = need(id);
      if (!r.deleted_at) throw new HttpError(409, 'not_in_trash', 'Mande a nota para a lixeira antes de apagar de vez.');
      db.prepare('DELETE FROM notes WHERE id = ?').run(r.id);
      return { ok: true };
    },

    versions(id) {
      const r = need(id);
      return db
        .prepare('SELECT id, version, title, saved_at, reason, length(body) AS size FROM versions WHERE note_id = ? ORDER BY id DESC')
        .all(r.id)
        .map((v) => ({ id: v.id, version: v.version, title: v.title, savedAt: v.saved_at, reason: v.reason, size: v.size }));
    },
    version(id, versionId) {
      const v = db.prepare('SELECT * FROM versions WHERE note_id = ? AND id = ?').get(String(id), Number(versionId));
      if (!v) throw new HttpError(404, 'not_found', 'Versão não encontrada.');
      return { id: v.id, version: v.version, title: v.title, body: v.body, savedAt: v.saved_at, reason: v.reason };
    },
    /** Volta o texto de uma versão antiga (o atual vai para o histórico). */
    restoreVersion(id, versionId) {
      return transaction(db, () => {
        const r = need(id);
        if (r.deleted_at) throw new HttpError(409, 'deleted', 'Restaure a nota da lixeira antes.', { note: toNote(r) });
        const v = this.version(id, versionId);
        snapshot(r, 'restauração');
        db.prepare('UPDATE notes SET title = ?, body = ?, version = version + 1, updated_at = ? WHERE id = ?').run(v.title, v.body, iso(), r.id);
        return toNote(row(r.id));
      });
    },

    db,
    close: () => db.close(),
  };
}
