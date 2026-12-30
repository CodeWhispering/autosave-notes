import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';
import '@fontsource/literata/400.css';
import '@fontsource/literata/600.css';
import './style.css';
import { $, fill, h } from './dom.js';
import { diffLines } from '../server/shared/merge.js';
import { createSync, NetworkError } from './sync.js';

// ------------------------------------------------------------------ API
let key = '';
try {
  key = sessionStorage.getItem('notas:chave') ?? '';
} catch {
  /* ok */
}
async function api(method, path, body, { keepalive = false } = {}) {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers, keepalive, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new NetworkError('sem conexão');
  }
  // proxy/servidor fora do ar conta como "sem conexão" (tenta de novo depois)
  if (res.status === 502 || res.status === 503 || res.status === 504) throw new NetworkError(`servidor indisponível (${res.status})`);
  const data = await res.json().catch(() => null);
  if (res.status === 401) {
    $('#keybar').hidden = false;
    $('#key-msg').textContent = key ? 'Chave recusada.' : 'Este bloco de notas exige chave de acesso.';
    $('#key').focus();
  }
  return { status: res.status, data };
}
$('#keybar').addEventListener('submit', (e) => {
  e.preventDefault();
  key = $('#key').value.trim();
  try {
    sessionStorage.setItem('notas:chave', key);
  } catch {
    /* ok */
  }
  $('#keybar').hidden = true;
  sync.sync();
});

// ------------------------------------------------------------------ estado
const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
const store = (() => {
  try {
    localStorage.setItem('notas:teste', '1');
    localStorage.removeItem('notas:teste');
    return localStorage;
  } catch {
    // sem armazenamento (modo privado restrito): funciona, mas só enquanto a aba estiver aberta
    const mem = new Map();
    return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k), memory: true };
  }
})();
const sync = createSync({ api, storage: store, newId, onChange });
let current = null;
let panel = null;

const titleOf = (n) => n.title.trim() || n.body.trim().split('\n')[0].slice(0, 80) || 'Nota sem título';
const snippet = (n) => {
  const lines = n.body.trim().split('\n').filter((l) => l.trim());
  return (n.title.trim() ? lines : lines.slice(1)).join(' ').slice(0, 110);
};
function ago(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const min = Math.round((Date.now() - d) / 60_000);
  if (min < 1) return 'agora';
  if (min < 60) return `há ${min} min`;
  const today = new Date();
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === today.toDateString()) return `hoje, ${time}`;
  const y = new Date(today);
  y.setDate(y.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `ontem, ${time}`;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

// ------------------------------------------------------------------ eventos da sincronização
function onChange(type, detail = {}) {
  if (type === 'merged' && detail.id === current) toast('Esta nota foi alterada em outro lugar: juntei as duas edições.');
  if (type === 'conflict' && detail.id !== current) toast(`Conflito em “${titleOf(sync.get(detail.id))}”: abra a nota para escolher.`);
  if (type === 'rejected') toast(`Não deu para salvar: ${detail.message}`);
  if (type === 'storage-error') toast('Sem espaço para guardar no navegador: as alterações vão direto para o servidor.');
  if (!booting) render();
}

// ------------------------------------------------------------------ desenhar
function render() {
  renderList();
  renderEditor();
  renderStatus();
}

function renderList() {
  const q = $('#search').value.trim().toLowerCase();
  const all = sync.all();
  const live = all.filter((n) => !n.trashed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const shown = q ? live.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(q)) : live;
  const trashed = all.filter((n) => n.trashed).length;
  $('#trash-count').textContent = trashed ? `(${trashed})` : '';
  fill(
    $('#notes'),
    shown.length
      ? shown.map((n) =>
          h(
            'li',
            {},
            h(
              'button',
              { type: 'button', class: `note ${n.id === current ? 'is-current' : ''}`, 'aria-current': n.id === current ? 'true' : null, dataset: { id: n.id }, onclick: () => openNote(n.id) },
              h('span', { class: 'note__title' }, titleOf(n)),
              h('span', { class: 'note__snippet' }, snippet(n) || '\u00a0'),
              h(
                'span',
                { class: 'note__meta' },
                ago(n.updatedAt),
                n.conflict ? h('span', { class: 'badge badge--bad' }, 'conflito') : n.error ? h('span', { class: 'badge badge--bad' }, 'não salva') : n.dirty ? h('span', { class: 'badge', title: 'Guardada neste aparelho, ainda não enviada' }, 'não enviada') : null,
              ),
            ),
          ),
        )
      : h('li', { class: 'notes__empty' }, q ? 'Nada encontrado.' : 'Nenhuma nota ainda.'),
  );
}

/** Mantém o cursor no lugar ao trocar o texto da caixa (quando a mudança veio de fora). */
function setValue(el, value) {
  if (el.value === value) return;
  const { selectionStart: a, selectionEnd: b } = el;
  const focused = document.activeElement === el;
  el.value = value;
  if (focused) el.setSelectionRange(Math.min(a, value.length), Math.min(b, value.length));
  if (el.tagName === 'TEXTAREA') autosize();
}

function renderEditor() {
  const n = current && sync.get(current);
  const open = Boolean(n && !n.trashed);
  $('#sheet').hidden = !open;
  $('#empty').hidden = open;
  for (const b of ['#open-history', '#trash-note']) $(b).disabled = !open;
  if (!open) {
    $('#conflict').hidden = true;
    return;
  }
  setValue($('#title'), n.title);
  setValue($('#body'), n.body);
  const readOnly = Boolean(n.conflict);
  $('#title').readOnly = readOnly;
  $('#body').readOnly = readOnly;
  $('#meta').textContent = `Criada ${ago(n.createdAt)} · ${n.body.trim() ? n.body.trim().split(/\s+/).length : 0} palavras`;
  renderConflict(n);
}

function renderStatus() {
  const n = current && sync.get(current);
  const el = $('#save-state');
  let text = '';
  let state = 'ok';
  if (n && !n.trashed) {
    if (n.conflict) [text, state] = ['Conflito: escolha qual versão fica', 'bad'];
    else if (n.error) [text, state] = [`Não salva: ${n.error}`, 'bad'];
    else if (!sync.online && n.dirty) [text, state] = ['Sem conexão · guardada neste aparelho', 'warn'];
    else if (n.dirty) [text, state] = ['Salvando…', 'busy'];
    else [text, state] = [`Salva ${ago(n.updatedAt) === 'agora' ? 'agora' : ago(n.updatedAt)}`, 'ok'];
  }
  el.textContent = text;
  el.dataset.state = state;
  const pend = sync.pendingCount;
  $('#conn').textContent = sync.online ? (store.memory ? 'Conectado · sem armazenamento local' : 'Conectado') : `Sem conexão${pend ? ` · ${pend} nota(s) na fila` : ''}`;
  $('#conn').dataset.online = String(sync.online);
}

/** Lado a lado: a versão deste aparelho e a salva em outro lugar, com as linhas diferentes marcadas. */
function renderConflict(n) {
  const box = $('#conflict');
  if (!n.conflict) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const act = (choice, label, cls = 'btn') =>
    h('button', {
      type: 'button',
      class: cls,
      onclick: async () => {
        try {
          await sync.resolve(n.id, choice);
          toast(choice === 'mine' ? 'Ficou a versão deste aparelho (a outra está no histórico).' : choice === 'theirs' ? 'Ficou a versão salva em outro lugar.' : 'As duas ficaram: a deste aparelho virou uma nota nova.');
        } catch (err) {
          toast(err instanceof NetworkError ? 'Sem conexão: tente de novo quando ela voltar.' : err.message);
        }
      },
    }, label);
  if (n.conflict.kind === 'deleted') {
    fill(
      box,
      h('p', { class: 'conflict__msg' }, h('strong', {}, 'Esta nota foi para a lixeira em outro lugar'), ' enquanto você editava aqui.'),
      h('div', { class: 'conflict__acts' }, act('mine', 'Restaurar com minhas alterações', 'btn btn--accent'), act('both', 'Guardar minhas alterações como nota nova'), act('theirs', 'Deixar na lixeira', 'btn btn--ghost')),
    );
    return;
  }
  const s = n.conflict.server;
  const ops = diffLines(s.body.split('\n'), n.body.split('\n'));
  const side = (which) =>
    h(
      'pre',
      { class: 'diff' },
      ops.flatMap(({ op, lines }) => {
        if (op === 'equal') return lines.map((l) => h('span', {}, `${l}\n`));
        const mine = op === 'add';
        if ((which === 'mine') !== mine) return [];
        return lines.map((l) => h('span', { class: mine ? 'diff__add' : 'diff__del' }, `${l || ' '}\n`));
      }),
    );
  fill(
    box,
    h('p', { class: 'conflict__msg' }, h('strong', {}, 'A nota foi alterada em outro lugar'), ' e as duas edições mexem no mesmo trecho. Qual fica?'),
    h(
      'div',
      { class: 'conflict__cols' },
      h('section', {}, h('h3', {}, 'Neste aparelho'), n.title !== s.title && h('p', { class: 'conflict__title' }, n.title || '(sem título)'), side('mine')),
      h('section', {}, h('h3', {}, `Salva em outro lugar · ${ago(s.updatedAt)}`), n.title !== s.title && h('p', { class: 'conflict__title' }, s.title || '(sem título)'), side('theirs')),
    ),
    h('div', { class: 'conflict__acts' }, act('mine', 'Ficar com a deste aparelho', 'btn btn--accent'), act('theirs', 'Ficar com a outra'), act('both', 'Manter as duas', 'btn btn--ghost')),
  );
}

// ------------------------------------------------------------------ ações
function openNote(id) {
  current = id;
  try {
    localStorage.setItem('notas:aberta', id);
  } catch {
    /* ok */
  }
  document.body.dataset.view = 'nota';
  closePanel();
  render();
  const n = sync.get(id);
  if (n && !n.conflict) (n.title || n.body ? $('#body') : $('#title')).focus();
}

function newNote() {
  const n = sync.create();
  $('#search').value = '';
  openNote(n.id);
  $('#title').focus();
}
$('#new-note').addEventListener('click', newNote);
$('#new-note-2').addEventListener('click', newNote);
$('#back').addEventListener('click', () => {
  document.body.dataset.view = 'lista';
  $(`.note[data-id="${current}"]`)?.focus();
});
$('#search').addEventListener('input', renderList);

$('#title').addEventListener('input', (e) => {
  sync.edit(current, { title: e.target.value });
  renderList();
  renderStatus();
});
$('#body').addEventListener('input', (e) => {
  sync.edit(current, { body: e.target.value });
  autosize();
  renderList();
  renderStatus();
});
$('#title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('#body').focus();
  }
});
function autosize() {
  const b = $('#body');
  b.style.height = 'auto';
  if (b.scrollHeight) b.style.height = `${b.scrollHeight}px`;
}

$('#trash-note').addEventListener('click', () => {
  const n = sync.get(current);
  sync.trash(current);
  const next = sync.all().filter((x) => !x.trashed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  current = next?.id ?? null;
  document.body.dataset.view = 'lista';
  render();
  toast(`“${titleOf(n)}” foi para a lixeira.`, { label: 'Desfazer', action: () => undoTrash(n.id) });
});
async function undoTrash(id) {
  const n = sync.get(id);
  if (!n) return;
  if (n.dirty) {
    // ainda não chegou ao servidor: só desmarca
    Object.assign(n, { trashed: false, deletedAt: null });
    sync.edit(id, {});
  } else {
    try {
      await sync.restore(id);
    } catch (err) {
      return toast(err instanceof NetworkError ? 'Sem conexão: restaure pela lixeira depois.' : err.message);
    }
  }
  openNote(id);
  return undefined;
}

// ------------------------------------------------------------------ painéis: histórico e lixeira
function openPanel(name, title, ...content) {
  panel = name;
  $('#panel-title').textContent = title;
  fill($('#panel-body'), content);
  $('#panel').hidden = false;
}
function closePanel() {
  panel = null;
  $('#panel').hidden = true;
}
$('#panel-close').addEventListener('click', closePanel);
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('#panel').hidden && closePanel());

const REASONS = { pausa: 'antes de uma pausa na edição', conflito: 'substituída num conflito', 'restauração': 'antes de restaurar outra versão' };
$('#open-history').addEventListener('click', async () => {
  const n = sync.get(current);
  if (!n) return;
  if (n.version === 0) return openPanel('historico', 'Histórico', h('p', { class: 'muted' }, 'A nota ainda não chegou ao servidor. O histórico começa quando ela for salva lá.'));
  try {
    const { status, data } = await api('GET', `/notas/${n.id}/versoes`);
    if (status !== 200) return toast(data?.error?.message ?? 'Não deu para abrir o histórico.');
    openPanel(
      'historico',
      'Histórico',
      h('p', { class: 'muted small' }, 'Uma versão é guardada quando a nota fica 5 minutos sem edição, antes de restaurar e quando um conflito é resolvido.'),
      data.length
        ? h(
            'ul',
            { class: 'versions' },
            data.map((v) => h('li', {}, h('button', { type: 'button', class: 'version', onclick: () => showVersion(n.id, v.id) }, h('strong', {}, ago(v.savedAt)), h('small', {}, `${REASONS[v.reason] ?? v.reason} · ${v.size.toLocaleString('pt-BR')} caracteres`)))),
          )
        : h('p', { class: 'muted' }, 'Nenhuma versão anterior ainda.'),
    );
  } catch {
    toast('Sem conexão: o histórico fica no servidor.');
  }
  return undefined;
});

async function showVersion(id, versionId) {
  try {
    const { status, data: v } = await api('GET', `/notas/${id}/versoes/${versionId}`);
    if (status !== 200) return toast(v?.error?.message ?? 'Versão não encontrada.');
    const n = sync.get(id);
    const ops = diffLines(n.body.split('\n'), v.body.split('\n'));
    openPanel(
      'versao',
      `Versão de ${new Date(v.savedAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}`,
      h('p', { class: 'muted small' }, 'Em verde, o que volta; riscado, o que sai do texto atual.'),
      v.title !== n.title && h('p', { class: 'conflict__title' }, `Título: ${v.title || '(sem título)'}`),
      h(
        'pre',
        { class: 'diff diff--panel' },
        ops.flatMap(({ op, lines }) => lines.map((l) => h('span', { class: op === 'add' ? 'diff__add' : op === 'del' ? 'diff__del' : '' }, `${l || ' '}\n`))),
      ),
      h(
        'div',
        { class: 'panel__acts' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn--accent',
            onclick: async () => {
              await sync.push(); // envia o que estiver pendente antes (fica no histórico)
              const r = await api('POST', `/notas/${id}/versoes/${versionId}/restaurar`).catch(() => null);
              if (!r) return toast('Sem conexão: tente quando ela voltar.');
              if (r.status !== 200) return toast(r.data?.error?.message ?? 'Não deu para restaurar.');
              await sync.pull();
              closePanel();
              toast('Versão restaurada. O texto que estava antes foi para o histórico.');
              return undefined;
            },
          },
          'Restaurar esta versão',
        ),
        h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => $('#open-history').click() }, 'Voltar'),
      ),
    );
  } catch {
    toast('Sem conexão: o histórico fica no servidor.');
  }
  return undefined;
}

$('#open-trash').addEventListener('click', renderTrash);
function renderTrash() {
  const items = sync
    .all()
    .filter((n) => n.trashed)
    .sort((a, b) => (b.deletedAt ?? b.updatedAt).localeCompare(a.deletedAt ?? a.updatedAt));
  openPanel(
    'lixeira',
    'Lixeira',
    h('p', { class: 'muted small' }, 'Notas na lixeira são apagadas de vez depois de 30 dias.'),
    items.length
      ? h(
          'ul',
          { class: 'trash' },
          items.map((n) => {
            let armed = false;
            const del = h('button', { type: 'button', class: 'btn btn--sm btn--danger' }, 'Apagar');
            del.addEventListener('click', async () => {
              if (!armed) {
                armed = true;
                del.textContent = 'Apagar de vez?';
                return;
              }
              try {
                await sync.purge(n.id);
                renderTrash();
              } catch (err) {
                toast(err instanceof NetworkError ? 'Sem conexão: tente de novo depois.' : err.message);
              }
            });
            return h(
              'li',
              {},
              h('span', { class: 'trash__title' }, titleOf(n), h('small', {}, n.deletedAt ? `apagada ${ago(n.deletedAt)}` : 'aguardando conexão')),
              h(
                'span',
                { class: 'trash__acts' },
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--sm',
                    disabled: !n.deletedAt,
                    onclick: async () => {
                      try {
                        await sync.restore(n.id);
                        openNote(n.id);
                      } catch (err) {
                        toast(err instanceof NetworkError ? 'Sem conexão: tente de novo depois.' : err.message);
                      }
                    },
                  },
                  'Restaurar',
                ),
                del,
              ),
            );
          }),
        )
      : h('p', { class: 'muted' }, 'A lixeira está vazia.'),
  );
}

// ------------------------------------------------------------------ aviso com "Desfazer"
let toastTimer;
function toast(message, undo) {
  const t = $('#toast');
  fill(t, h('span', {}, message), undo && h('button', { type: 'button', class: 'toast__btn', onclick: () => ((t.hidden = true), undo.action()) }, undo.label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), undo ? 8000 : 5000);
}

// ------------------------------------------------------------------ rede, outras abas, sair
window.addEventListener('online', () => sync.sync());
window.addEventListener('offline', () => renderStatus());
window.addEventListener('storage', (e) => e.key === 'notas:v1' && e.newValue && sync.absorb(e.newValue));
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sync.sync());
window.addEventListener('pagehide', () => sync.flushOnExit((path, body) => api('PUT', path, body, { keepalive: true }).catch(() => {})));
setInterval(renderStatus, 30_000); // "salva há 2 min" continua certo

// ------------------------------------------------------------------ início
let booting = true;
sync.load();
let saved = null;
try {
  saved = localStorage.getItem('notas:aberta');
} catch {
  /* ok */
}
const pick = () => {
  const live = sync.all().filter((n) => !n.trashed).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return live.find((n) => n.id === saved)?.id ?? live[0]?.id ?? null;
};
current = pick();
booting = false;
render();
sync.sync().finally(() => {
  if (!current || !sync.get(current)) current = pick();
  if (window.matchMedia?.('(min-width: 760px)').matches || !current) document.body.dataset.view = current ? 'nota' : 'lista';
  render();
  document.body.dataset.state = 'pronto';
  sync.startPolling();
});
