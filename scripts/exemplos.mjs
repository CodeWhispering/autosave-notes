/**
 * Notas de exemplo para a demonstração e os testes (conteúdo inventado).
 * As edições são feitas com o relógio avançando, então o histórico de versões é de verdade.
 */
export const IDS = {
  reuniao: 'demo-reuniao-fornecedor',
  compras: 'demo-lista-de-compras',
  blog: 'demo-ideias-blog',
  viagem: 'demo-roteiro-viagem',
  antiga: 'demo-nota-antiga',
};

export function seed(notes, clock, base = new Date()) {
  const at = (minutesAgo) => (clock.now = new Date(base.getTime() - minutesAgo * 60_000));
  const edit = (id, title, body) => {
    const cur = (() => {
      try {
        return notes.get(id);
      } catch {
        return null;
      }
    })();
    return notes.save(id, { title, body, baseVersion: cur?.version ?? 0 }).note;
  };

  at(60 * 24 * 3);
  edit(IDS.viagem, 'Roteiro da viagem', 'Dia 1 — chegada e centro histórico\nDia 2 — museu e mercado\nDia 3 — praia');
  at(60 * 24 * 2);
  edit(IDS.viagem, 'Roteiro da viagem', 'Dia 1 — chegada e centro histórico\nDia 2 — museu pela manhã, mercado à tarde\nDia 3 — praia e volta à noite\n\nReservar o passeio de barco até quarta.');

  at(60 * 26);
  edit(IDS.reuniao, 'Reunião com o fornecedor', 'Pauta\n- prazo de entrega das caixas\n- reajuste de preço');
  at(60 * 25);
  edit(IDS.reuniao, 'Reunião com o fornecedor', 'Pauta\n- prazo de entrega das caixas\n- reajuste de preço\n- frete para o interior');
  at(60 * 3);
  edit(
    IDS.reuniao,
    'Reunião com o fornecedor',
    'Pauta\n- prazo de entrega das caixas: passa de 10 para 7 dias úteis\n- reajuste de preço: 4% a partir de fevereiro\n- frete para o interior: grátis acima de 50 caixas\n\nPróximos passos\n- enviar a ata por e-mail até sexta\n- revisar o contrato com o jurídico',
  );
  at(42);
  edit(
    IDS.reuniao,
    'Reunião com o fornecedor',
    'Pauta\n- prazo de entrega das caixas: passa de 10 para 7 dias úteis\n- reajuste de preço: 4% a partir de fevereiro (pedimos 3%)\n- frete para o interior: grátis acima de 50 caixas\n\nPróximos passos\n- enviar a ata por e-mail até sexta\n- revisar o contrato com o jurídico\n- marcar nova conversa em março',
  );

  at(90);
  edit(IDS.blog, 'Ideias para o blog', 'Como organizar a semana em 15 minutos\nO que aprendi trocando de editor de texto\nChecklist para publicar um site pequeno');
  at(12);
  edit(IDS.compras, 'Lista de compras', 'Café\nPão integral\nFrutas da semana\nDetergente\nPilhas AA');

  at(60 * 24 * 5);
  edit(IDS.antiga, 'Rascunho antigo', 'Texto que não serve mais.');
  at(60 * 24);
  notes.trash(IDS.antiga);
  clock.now = null;
  return IDS;
}
