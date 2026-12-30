/**
 * Diferença e mesclagem de textos linha a linha (usado no navegador e nos testes).
 *
 * merge3(base, minha, deles): junta duas edições feitas a partir da mesma versão.
 * Mudanças em linhas diferentes entram as duas; quando as duas mexem no mesmo trecho
 * de jeitos diferentes, é conflito — e a pessoa decide.
 */

const LCS_LIMIT = 4_000_000; // células da tabela; acima disso, trata o miolo como um bloco só

/**
 * Operações para transformar `a` em `b`: [{ op: 'equal'|'del'|'add', lines: [...] }].
 * Tira o começo e o fim iguais antes de calcular (o caso comum é uma mudança pequena).
 */
export function diffLines(a, b) {
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  const ops = [];
  const push = (op, line) => {
    const last = ops.at(-1);
    if (last && last.op === op) last.lines.push(line);
    else ops.push({ op, lines: [line] });
  };
  a.slice(0, pre).forEach((l) => push('equal', l));
  if (A.length * B.length > LCS_LIMIT) {
    A.forEach((l) => push('del', l));
    B.forEach((l) => push('add', l));
  } else {
    // tabela de maior subsequência comum (de trás para frente)
    const n = A.length;
    const m = B.length;
    const t = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) t[i][j] = A[i] === B[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) {
        push('equal', A[i]);
        i += 1;
        j += 1;
      } else if (t[i + 1][j] >= t[i][j + 1]) push('del', A[i++]);
      else push('add', B[j++]);
    }
    while (i < n) push('del', A[i++]);
    while (j < m) push('add', B[j++]);
  }
  a.slice(a.length - suf).forEach((l) => push('equal', l));
  return ops;
}

/** Trechos alterados em relação à base: { start, end (exclusivo, na base), lines (novas) }. */
function hunks(base, other) {
  const out = [];
  let pos = 0;
  let cur = null;
  for (const { op, lines } of diffLines(base, other)) {
    if (op === 'equal') {
      if (cur) out.push(cur);
      cur = null;
      pos += lines.length;
      continue;
    }
    cur ??= { start: pos, end: pos, lines: [] };
    if (op === 'del') {
      pos += lines.length;
      cur.end = pos;
    } else cur.lines.push(...lines);
  }
  if (cur) out.push(cur);
  return out;
}

const touches = (x, y) => {
  // inserções no mesmo ponto conflitam; inserção dentro de um trecho alterado também
  if (x.start === x.end && y.start === y.end) return x.start === y.start;
  if (x.start === x.end) return x.start > y.start && x.start < y.end;
  if (y.start === y.end) return y.start > x.start && y.start < x.end;
  return x.start < y.end && y.start < x.end;
};

/**
 * Mescla de três vias. Devolve { clean, text, conflicts } — `text` com marcadores
 * <<<<<<< / ======= / >>>>>>> nos trechos em conflito (só para mostrar; a interface
 * deixa a pessoa escolher em vez de salvar marcadores).
 */
export function merge3(baseText, mineText, theirsText, { mineLabel = 'minha versão', theirsLabel = 'outra versão' } = {}) {
  if (mineText === theirsText) return { clean: true, text: mineText, conflicts: 0 };
  if (baseText === mineText) return { clean: true, text: theirsText, conflicts: 0 };
  if (baseText === theirsText) return { clean: true, text: mineText, conflicts: 0 };
  const base = baseText.split('\n');
  const all = [...hunks(base, mineText.split('\n')).map((h) => ({ ...h, side: 'mine' })), ...hunks(base, theirsText.split('\n')).map((h) => ({ ...h, side: 'theirs' }))].sort(
    (x, y) => x.start - y.start || x.end - y.end,
  );
  // agrupa trechos que se tocam
  const groups = [];
  for (const h of all) {
    const g = groups.at(-1);
    if (g && g.items.some((x) => touches(x, h))) {
      g.items.push(h);
      g.start = Math.min(g.start, h.start);
      g.end = Math.max(g.end, h.end);
    } else groups.push({ start: h.start, end: h.end, items: [h] });
  }
  const out = [];
  let pos = 0;
  let conflicts = 0;
  const rebuild = (side, g) => {
    // texto de um lado para o trecho [g.start, g.end) da base
    const lines = [];
    let p = g.start;
    for (const h of g.items.filter((x) => x.side === side).sort((x, y) => x.start - y.start)) {
      lines.push(...base.slice(p, h.start), ...h.lines);
      p = h.end;
    }
    lines.push(...base.slice(p, g.end));
    return lines;
  };
  for (const g of groups) {
    out.push(...base.slice(pos, g.start));
    const sides = new Set(g.items.map((x) => x.side));
    if (sides.size === 1) out.push(...rebuild([...sides][0], g));
    else {
      const mine = rebuild('mine', g);
      const theirs = rebuild('theirs', g);
      if (mine.join('\n') === theirs.join('\n')) out.push(...mine);
      else {
        conflicts += 1;
        out.push(`<<<<<<< ${mineLabel}`, ...mine, '=======', ...theirs, `>>>>>>> ${theirsLabel}`);
      }
    }
    pos = g.end;
  }
  out.push(...base.slice(pos));
  return { clean: conflicts === 0, text: out.join('\n'), conflicts };
}

/** Resumo para o histórico: quantas linhas entraram e saíram. */
export function changeSummary(before, after) {
  let added = 0;
  let removed = 0;
  for (const { op, lines } of diffLines(String(before).split('\n'), String(after).split('\n'))) {
    if (op === 'add') added += lines.length;
    if (op === 'del') removed += lines.length;
  }
  return { added, removed };
}
