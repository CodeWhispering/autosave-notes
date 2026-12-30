/**
 * Sincronização das notas entre o navegador e o servidor.
 *
 * - Tudo que é digitado vai primeiro para o armazenamento do navegador (não se perde se a
 *   aba fechar ou a conexão cair) e depois para o servidor, alguns instantes após parar de digitar.
 * - Sem conexão, as alterações ficam na fila e são enviadas quando ela volta.
 * - Se a nota mudou em outro lugar, tenta juntar as duas edições (linhas diferentes);
 *   se as duas mexeram no mesmo trecho, marca conflito para a pessoa decidir.
 *
 * Dependências entram por parâmetro (armazenamento, API, relógio), então os testes
 * rodam esta lógica sem navegador.
 */
import { merge3 } from '../server/shared/merge.js';

const KEY = 'notas:v1';
const DEBOUNCE = 800;
const MAX_WAIT = 4000;
const POLL = 15_000;

export class NetworkError extends Error {}

export function createSync({ api, storage, newId, now = () => Date.now(), onChange = () => {}, timers = globalThis }) {
  /** id → { id, title, body, version, base: {title, body}, dirty, trashed, deletedAt, updatedAt, createdAt, conflict } */
  let notes = new Map();
  let lastSync = null;
  let online = true;
  let pushing = false;
  let pushTimer = null;
  let firstDirtyAt = null;
  let retryTimer = null;
  let retryDelay = 2000;
  const events = [];

  const emit = (type, detail) => {
    events.push({ type, ...detail });
    onChange(type, detail);
  };

  function save() {
    try {
      storage.setItem(KEY, JSON.stringify({ notes: [...notes.values()], lastSync }));
      return true;
    } catch {
      emit('storage-error');
      return false;
    }
  }
  function load() {
    try {
      const raw = JSON.parse(storage.getItem(KEY) ?? 'null');
      if (raw?.notes) {
        notes = new Map(raw.notes.map((n) => [n.id, n]));
        lastSync = raw.lastSync ?? null;
      }
    } catch {
      /* armazenamento ilegível: começa do servidor */
    }
  }

  /** Outra aba gravou: adota o que for mais novo, sem perder o que esta aba ainda não enviou. */
  function absorb(raw) {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    for (const other of data?.notes ?? []) {
      const mine = notes.get(other.id);
      if (!mine || other.version > mine.version || (!mine.dirty && (other.dirty || other.updatedAt > mine.updatedAt))) notes.set(other.id, other);
    }
    if (data?.lastSync && (!lastSync || data.lastSync > lastSync)) lastSync = data.lastSync;
    emit('changed', { from: 'tab' });
  }

  const pending = () => [...notes.values()].filter((n) => n.dirty && !n.conflict);
  const schedule = () => {
    timers.clearTimeout(pushTimer);
    firstDirtyAt ??= now();
    // digitação contínua: envia no máximo a cada MAX_WAIT
    const wait = Math.max(0, Math.min(DEBOUNCE, MAX_WAIT - (now() - firstDirtyAt)));
    pushTimer = timers.setTimeout(() => push(), wait);
  };

  function setOnline(value) {
    if (online === value) return;
    online = value;
    emit(value ? 'online' : 'offline');
    if (value) {
      retryDelay = 2000;
      timers.clearTimeout(retryTimer);
    }
  }
  function retryLater() {
    timers.clearTimeout(retryTimer);
    retryTimer = timers.setTimeout(() => sync(), retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30_000);
  }

  /** Envia as notas alteradas. */
  async function push() {
    if (pushing) return schedule();
    pushing = true;
    firstDirtyAt = null;
    try {
      for (const n of pending()) {
        const sent = { title: n.title, body: n.body, trashed: n.trashed };
        let res;
        try {
          if (n.trashed && n.version === 0) {
            // criada e apagada sem nunca chegar ao servidor
            notes.delete(n.id);
            continue;
          }
          res = n.trashed && !n.deletedAt ? await api('DELETE', `/notas/${n.id}`) : await api('PUT', `/notas/${n.id}`, { title: n.title, body: n.body, baseVersion: n.version });
        } catch (err) {
          if (err instanceof NetworkError) {
            setOnline(false);
            save();
            retryLater();
            return undefined;
          }
          throw err;
        }
        setOnline(true);
        const cur = notes.get(n.id);
        if (!cur) continue;
        if (res.status === 200 || res.status === 201) {
          const s = res.data;
          const changedMeanwhile = cur.title !== sent.title || cur.body !== sent.body || cur.trashed !== sent.trashed;
          Object.assign(cur, { version: s.version, base: { title: s.title, body: s.body }, deletedAt: s.deletedAt, createdAt: s.createdAt, dirty: changedMeanwhile });
          if (sent.trashed) cur.dirty = false;
          emit('saved', { id: n.id });
        } else if (res.status === 409) {
          resolveRemote(cur, res.data.error);
        } else if (res.status === 404 && n.trashed) {
          notes.delete(n.id);
        } else {
          cur.error = res.data?.error?.message ?? `Erro ${res.status}`;
          cur.dirty = false; // não fica tentando algo que o servidor recusa (ex.: nota grande demais)
          emit('rejected', { id: n.id, message: cur.error });
        }
      }
    } finally {
      pushing = false;
      save();
      emit('changed', { from: 'push' });
    }
    if (pending().length) schedule();
    return undefined;
  }

  /** Servidor respondeu 409: junta as edições se der; senão, marca conflito. */
  function resolveRemote(cur, error) {
    const server = error?.details?.note;
    if (error?.code === 'deleted' || (server && server.deletedAt)) {
      cur.conflict = { kind: 'deleted', server };
      emit('conflict', { id: cur.id, kind: 'deleted' });
      return;
    }
    if (!server) {
      // nota sumiu do servidor (apagada de vez): recria a partir daqui
      cur.version = 0;
      cur.dirty = true;
      return;
    }
    const base = cur.base ?? { title: '', body: '' };
    const body = merge3(base.body, cur.body, server.body);
    const titleClash = cur.title !== base.title && server.title !== base.title && cur.title !== server.title;
    if (body.clean && !titleClash) {
      const title = cur.title !== base.title ? cur.title : server.title;
      Object.assign(cur, { title, body: body.text, version: server.version, base: { title: server.title, body: server.body }, dirty: title !== server.title || body.text !== server.body });
      emit('merged', { id: cur.id });
    } else {
      cur.conflict = { kind: 'edit', server };
      emit('conflict', { id: cur.id, kind: 'edit' });
    }
  }

  /** Busca o que mudou no servidor desde a última vez. */
  async function pull() {
    let res;
    try {
      res = await api('GET', `/notas${lastSync ? `?desde=${encodeURIComponent(lastSync)}` : ''}`);
    } catch (err) {
      if (err instanceof NetworkError) {
        setOnline(false);
        retryLater();
        return false;
      }
      throw err;
    }
    setOnline(true);
    if (res.status !== 200) return false;
    let changed = false;
    for (const s of res.data.notes) {
      const cur = notes.get(s.id);
      if (cur && cur.version >= s.version) continue;
      changed = true;
      if (cur && cur.dirty) {
        // editando aqui também: o envio vai detectar e juntar/avisar; guarda a versão nova
        cur.remote = s;
        continue;
      }
      notes.set(s.id, { id: s.id, title: s.title, body: s.body, version: s.version, base: { title: s.title, body: s.body }, dirty: false, trashed: Boolean(s.deletedAt), deletedAt: s.deletedAt, updatedAt: s.updatedAt, createdAt: s.createdAt });
    }
    // nota apagada de vez em outro lugar não aparece em "desde"; a lista completa resolve
    if (!lastSync) for (const id of [...notes.keys()]) if (!res.data.notes.some((s) => s.id === id) && notes.get(id).version > 0 && !notes.get(id).dirty) notes.delete(id);
    lastSync = res.data.serverTime;
    save();
    if (changed) emit('changed', { from: 'server' });
    return true;
  }

  async function sync() {
    if (await pull()) await push();
  }

  const api$ = {
    load,
    absorb,
    sync,
    push,
    pull,
    events,
    get online() {
      return online;
    },
    get pendingCount() {
      return pending().length;
    },
    get lastSync() {
      return lastSync;
    },
    all: () => [...notes.values()],
    get: (id) => notes.get(id),

    create({ title = '', body = '' } = {}) {
      const t = new Date(now()).toISOString();
      const n = { id: newId(), title, body, version: 0, base: { title: '', body: '' }, dirty: true, trashed: false, deletedAt: null, updatedAt: t, createdAt: t };
      notes.set(n.id, n);
      save();
      schedule();
      emit('changed', { from: 'local' });
      return n;
    },

    /** Edição local: grava já no navegador e agenda o envio. */
    edit(id, { title, body }) {
      const n = notes.get(id);
      if (!n || n.trashed) return null;
      if (title !== undefined) n.title = title;
      if (body !== undefined) n.body = body;
      n.dirty = true;
      n.error = null;
      n.updatedAt = new Date(now()).toISOString();
      save();
      schedule();
      return n;
    },

    trash(id) {
      const n = notes.get(id);
      if (!n) return;
      Object.assign(n, { trashed: true, dirty: true, deletedAt: null, conflict: null, updatedAt: new Date(now()).toISOString() });
      save();
      schedule();
      emit('changed', { from: 'local' });
    },

    async restore(id) {
      const res = await api('POST', `/notas/${id}/restaurar`);
      if (res.status !== 200) throw new Error(res.data?.error?.message ?? 'Não deu para restaurar.');
      const s = res.data;
      notes.set(id, { ...notes.get(id), title: s.title, body: s.body, version: s.version, base: { title: s.title, body: s.body }, dirty: false, trashed: false, deletedAt: null, conflict: null, updatedAt: s.updatedAt });
      save();
      emit('changed', { from: 'local' });
    },

    async purge(id) {
      const res = await api('DELETE', `/notas/${id}/definitivo`);
      if (res.status !== 200 && res.status !== 404) throw new Error(res.data?.error?.message ?? 'Não deu para apagar.');
      notes.delete(id);
      save();
      emit('changed', { from: 'local' });
    },

    /**
     * Resolve um conflito: 'mine' grava a versão deste aparelho por cima (a outra vai para o
     * histórico), 'theirs' adota a do servidor, 'both' guarda a deste aparelho como nota nova.
     */
    async resolve(id, choice) {
      const n = notes.get(id);
      const server = n?.conflict?.server;
      if (!n?.conflict) return null;
      if (n.conflict.kind === 'deleted') {
        if (choice === 'mine') {
          await api$.restore(id);
          const r = notes.get(id);
          Object.assign(r, { title: n.title, body: n.body, dirty: true });
          await push();
        } else {
          const copy = choice === 'both' ? api$.create({ title: n.title, body: n.body }) : null;
          Object.assign(n, { trashed: true, deletedAt: server.deletedAt, version: server.version, dirty: false, conflict: null });
          save();
          if (copy) await push();
        }
        emit('changed', { from: 'local' });
        return notes.get(id);
      }
      if (choice === 'mine') {
        const res = await api('PUT', `/notas/${id}/sobrescrever`, { title: n.title, body: n.body });
        if (res.status !== 200) throw new Error(res.data?.error?.message ?? 'Não deu para salvar.');
        Object.assign(n, { version: res.data.version, base: { title: res.data.title, body: res.data.body }, dirty: false, conflict: null });
      } else {
        const mine = { title: n.title, body: n.body };
        Object.assign(n, { title: server.title, body: server.body, version: server.version, base: { title: server.title, body: server.body }, dirty: false, conflict: null });
        if (choice === 'both') {
          api$.create({ title: `${mine.title || 'Sem título'} (cópia deste aparelho)`, body: mine.body });
          await push();
        }
      }
      save();
      emit('changed', { from: 'local' });
      return n;
    },

    /** Liga a consulta periódica ao servidor. */
    startPolling() {
      const tick = () => {
        sync().finally(() => (api$.pollTimer = timers.setTimeout(tick, POLL)));
      };
      api$.pollTimer = timers.setTimeout(tick, POLL);
    },

    /** Na hora de fechar a aba: tenta enviar o que falta (o navegador deixa terminar com keepalive). */
    flushOnExit(beacon) {
      for (const n of pending()) if (!n.trashed) beacon(`/notas/${n.id}`, { title: n.title, body: n.body, baseVersion: n.version });
    },
  };
  return api$;
}
