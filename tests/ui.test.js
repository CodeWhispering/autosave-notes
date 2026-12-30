// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';
import { IDS } from '../scripts/exemplos.mjs';

const nodeFetch = globalThis.fetch;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const text = (el) => (typeof el === 'string' ? $(el) : el)?.textContent.replace(/\s+/g, ' ').trim();
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 20));
  }
};
const note = (title) => $$('.note').find((b) => text($('.note__title', b)) === title);
const button = (label, root = document) => $$('button', root).find((b) => text(b) === label);
const typeBody = (value) => {
  const b = $('#body');
  b.value = value;
  b.dispatchEvent(new Event('input', { bubbles: true }));
};
let server;
let offline = false;
const remote = async (method, p, body) => (await nodeFetch(server.base + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();

beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'));
  globalThis.fetch = (u, o) => (offline ? Promise.reject(new TypeError('Failed to fetch')) : nodeFetch(server.base + u, o));
  localStorage.clear();
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/, '');
  await import('../src/main.js');
  await until(() => document.body.dataset.state === 'pronto');
});
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  globalThis.fetch = nodeFetch;
  await server?.stop();
});

describe('interface', () => {
  it('lista as notas mais recentes primeiro, com trecho e lixeira com contagem', () => {
    expect($$('.note__title').map(text)).toEqual(['Lista de compras', 'Reunião com o fornecedor', 'Ideias para o blog', 'Roteiro da viagem']);
    expect(text($('.note__snippet', note('Lista de compras')))).toBe('Café Pão integral Frutas da semana Detergente Pilhas AA');
    expect(text('#trash-count')).toBe('(1)');
    expect(text('#conn')).toBe('Conectado');
  });

  it('digitar mostra "Salvando…" e, logo depois, salva no servidor', async () => {
    note('Lista de compras').click();
    typeBody('Café\nPão integral\nFrutas da semana\nDetergente\nPilhas AA\nAzeite');
    expect(text('#save-state')).toBe('Salvando…');
    expect($('.badge', note('Lista de compras')).textContent).toBe('não enviada');
    await until(() => $('#save-state').dataset.state === 'ok');
    expect((await remote('GET', `/api/notas/${IDS.compras}`)).body.endsWith('Azeite')).toBe(true);
  });

  it('sem conexão: continua escrevendo, guarda no aparelho e envia quando a rede volta', async () => {
    offline = true;
    typeBody('Café\nPão integral\nFrutas da semana\nDetergente\nPilhas AA\nAzeite\nGuardanapos');
    await until(() => text('#save-state') === 'Sem conexão · guardada neste aparelho', 8000);
    expect(text('#conn')).toBe('Sem conexão · 1 nota(s) na fila');
    expect(JSON.parse(localStorage.getItem('notas:v1')).notes.find((n) => n.id === IDS.compras).body).toMatch(/Guardanapos$/);
    offline = false;
    window.dispatchEvent(new Event('online'));
    await until(() => $('#save-state').dataset.state === 'ok' && text('#conn') === 'Conectado', 8000);
    expect((await remote('GET', `/api/notas/${IDS.compras}`)).body).toMatch(/Guardanapos$/);
  });

  it('nota nova: título no primeiro campo, aparece na lista e vai para o servidor', async () => {
    $('#new-note').click();
    expect(document.activeElement.id).toBe('title');
    $('#title').value = 'Ideia rápida';
    $('#title').dispatchEvent(new Event('input', { bubbles: true }));
    typeBody('Escrever sobre testes de interface');
    expect($$('.note__title').map(text)[0]).toBe('Ideia rápida');
    await until(() => $('#save-state').dataset.state === 'ok');
    const all = (await remote('GET', '/api/notas')).notes;
    expect(all.some((n) => n.title === 'Ideia rápida' && n.body === 'Escrever sobre testes de interface')).toBe(true);
  });

  it('edição em outro aparelho, em outra linha: junta sozinho e avisa', async () => {
    note('Ideias para o blog').click();
    const cur = await remote('GET', `/api/notas/${IDS.blog}`);
    await remote('PUT', `/api/notas/${IDS.blog}`, { title: cur.title, body: cur.body.replace('em 15 minutos', 'em 10 minutos'), baseVersion: cur.version });
    typeBody(`${$('#body').value}\nComparativo de hospedagens`);
    await until(() => text('#toast').includes('juntei as duas edições'));
    await until(() => $('#body').value.includes('em 10 minutos') && $('#save-state').dataset.state === 'ok');
    expect((await remote('GET', `/api/notas/${IDS.blog}`)).body).toBe('Como organizar a semana em 10 minutos\nO que aprendi trocando de editor de texto\nChecklist para publicar um site pequeno\nComparativo de hospedagens');
  });

  it('mesma linha mudada nos dois: mostra as duas versões e "ficar com a outra" adota a do servidor', async () => {
    note('Roteiro da viagem').click();
    const cur = await remote('GET', `/api/notas/${IDS.viagem}`);
    await remote('PUT', `/api/notas/${IDS.viagem}`, { title: cur.title, body: cur.body.replace('Dia 3 — praia e volta à noite', 'Dia 3 — aeroporto às 17h'), baseVersion: cur.version });
    typeBody($('#body').value.replace('Dia 3 — praia e volta à noite', 'Dia 3 — trilha'));
    await until(() => !$('#conflict').hidden);
    expect(text('#save-state')).toBe('Conflito: escolha qual versão fica');
    expect($('#body').readOnly).toBe(true);
    expect(text($$('#conflict pre')[0])).toMatch(/Dia 3 — trilha/);
    expect(text($$('#conflict pre')[1])).toMatch(/Dia 3 — aeroporto às 17h/);
    expect(text($('.badge', note('Roteiro da viagem')))).toBe('conflito');
    button('Ficar com a outra', $('#conflict')).click();
    await until(() => $('#conflict').hidden && $('#body').value.includes('aeroporto às 17h'));
    expect($('#body').readOnly).toBe(false);
  });

  it('histórico mostra a diferença e restaura uma versão antiga', async () => {
    note('Reunião com o fornecedor').click();
    $('#open-history').click();
    await until(() => $$('.version').length === 3);
    $$('.version')[2].click();
    await until(() => $('.diff--panel'));
    expect($$('.diff--panel .diff__del').length).toBeGreaterThan(0);
    button('Restaurar esta versão').click();
    await until(() => $('#body').value === 'Pauta\n- prazo de entrega das caixas\n- reajuste de preço');
    expect(text('#toast')).toMatch(/Versão restaurada/);
  });

  it('lixeira com desfazer; restaurar pelo painel', async () => {
    note('Ideia rápida').click();
    $('#trash-note').click();
    expect(note('Ideia rápida')).toBeUndefined();
    await until(() => text('#trash-count') === '(2)');
    button('Desfazer', $('#toast')).click();
    await until(() => note('Ideia rápida'));
    note('Ideia rápida').click();
    $('#trash-note').click();
    await until(() => !$$('.note').some((n) => text(n).includes('Ideia rápida')));
    await new Promise((r) => setTimeout(r, 1200)); // envia a ida para a lixeira
    $('#open-trash').click();
    const item = await until(() => $$('.trash li').find((li) => text(li).includes('Ideia rápida')));
    await until(() => !button('Restaurar', item).disabled);
    button('Restaurar', item).click();
    await until(() => note('Ideia rápida') && text('#trash-count') === '(1)');
  });
});
