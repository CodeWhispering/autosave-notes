![Bloco de notas com salvamento automático](.github/banner.png)

# Bloco de notas com salvamento automático

[![Testes](https://github.com/CodeWhispering/autosave-notes/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/autosave-notes/actions/workflows/testes.yml)

Bloco de notas que **salva sozinho enquanto você digita**, **funciona sem conexão** e **não perde edições** feitas em duas abas ou dois aparelhos ao mesmo tempo. Quando a mesma nota muda em dois lugares, ele junta as edições sozinho (mesclagem de três vias). Só pergunta quando as duas mexem no mesmo trecho.

![Nota aberta com a lista ao lado](screenshots/desktop.png)

## O que faz

- **Salvamento automático em duas etapas**:
  1. cada tecla vai primeiro para o armazenamento do navegador. Fechar a aba ou perder a conexão não apaga nada;
  2. ~0,8 s depois de parar de digitar (ou a cada 4 s, em digitação contínua), a nota vai para o servidor.

  O topo mostra o estado: *Salvando…*, *Salva agora*, *Sem conexão · guardada neste aparelho*, *Conflito*.
- **Sem conexão**:
  - dá para continuar escrevendo e até criar notas novas (o identificador é gerado no navegador);
  - as alterações ficam numa fila ("2 nota(s) na fila"), com novas tentativas espaçadas (2 s, 4 s… até 30 s);
  - a fila é enviada sozinha quando a rede volta.
- **Duas abas ou dois aparelhos** — cada gravação diz em que versão se baseou. Se o servidor já tiver uma versão mais nova:
  - **linhas diferentes** → as duas edições são juntadas automaticamente, com aviso;
  - **o mesmo trecho mudado de jeitos diferentes** → a nota fica em modo de conflito, mostrando as duas versões lado a lado com as diferenças marcadas, e a pessoa escolhe:
    - **ficar com a deste aparelho**: a outra vai para o histórico;
    - **ficar com a outra**;
    - **manter as duas**: a deste aparelho vira uma nota nova;
  - **nota apagada em outro lugar enquanto você editava** → oferece restaurar com as alterações, guardar como nota nova ou deixar na lixeira.
- Abas abertas no mesmo navegador se atualizam entre si. O servidor é consultado a cada 15 s e quando a aba volta a ficar visível.
- **Histórico de versões**:
  - uma foto da nota é guardada quando ela fica 5 minutos sem edição, antes de restaurar e quando um conflito é resolvido (até 50 por nota);
  - a diferença para o texto atual aparece marcada (o que volta e o que sai), e dá para **restaurar** qualquer versão.
- **Lixeira** com **Desfazer**, restauração e "apagar de vez" (só para o que já está na lixeira). Depois de 30 dias, a nota sai sozinha.
- Busca no título e no texto, e lista ordenada pela mais recente.
- No celular, a lista e a nota ocupam a tela uma de cada vez.
- Fonte Atkinson Hyperlegible na interface, feita para leitura fácil, e Literata no texto.

| Sem conexão | Edições juntadas | Conflito | Histórico | Celular |
|---|---|---|---|---|
| ![Sem conexão](screenshots/offline.png) | ![Mesclagem](screenshots/mesclagem.png) | ![Conflito](screenshots/conflito.png) | ![Histórico](screenshots/historico.png) | ![Celular](screenshots/mobile-nota.png) |

## Como rodar

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto com os dados de demonstração.

Requer **Node.js 22.13 ou mais novo**: o banco é o SQLite que já vem no Node. As únicas dependências de produção são as fontes.

```bash
npm install
npm run build && npm start      # http://127.0.0.1:3044
# desenvolvimento: npm run dev  (API + Vite em http://localhost:5173)
```

| `.env` | Padrão | |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3044` | fora do localhost exige `API_KEY` |
| `API_KEY` | — | 16+ caracteres; o navegador pede a chave e envia no cabeçalho `X-Api-Key` |
| `DATABASE_FILE` | `data/notas.db` | |

### Demonstração

```bash
npm run build && npm run demo   # http://127.0.0.1:3044
```

A demonstração usa um banco em memória com notas inventadas e histórico de verdade (as edições foram feitas com o relógio avançando). Para ver a mesclagem e o conflito, abra em duas abas e edite a mesma nota. Para ver o modo sem conexão, desligue a rede no DevTools (aba Network → Offline).

## API

| Método | Rota | |
|---|---|---|
| GET | `/api/notas?desde=ISO` | notas (só as que mudaram desde a data, inclusive as da lixeira) + `serverTime` |
| GET | `/api/notas/:id` | |
| PUT | `/api/notas/:id` | `{ title, body, baseVersion }`: cria (201, `baseVersion: 0`) ou atualiza (200). Versão velha → 409 `version_conflict` com a nota atual; nota na lixeira → 409 `deleted` |
| PUT | `/api/notas/:id/sobrescrever` | grava por cima (a versão anterior vai para o histórico) |
| DELETE | `/api/notas/:id` · `/api/notas/:id/definitivo` | lixeira · apagar de vez |
| POST | `/api/notas/:id/restaurar` | |
| GET | `/api/notas/:id/versoes` · `/api/notas/:id/versoes/:v` | histórico |
| POST | `/api/notas/:id/versoes/:v/restaurar` | |

## Testes

```bash
npm test
```

São 29 testes.

**Regras** (9):
- **mesclagem de três vias** (linhas diferentes, mesma mudança dos dois lados, conflito marcado);
- versões e 409;
- histórico com pausa, poda e restauração;
- lixeira e limpeza de 30 dias;
- "mudou desde".

**Sincronização** (8): o código que roda no navegador, testado contra o servidor real com dois "aparelhos" e relógio controlado:
- envio e recebimento;
- **sem conexão com a aba fechando e abrindo de novo**;
- edições juntadas;
- conflito com cada escolha, e nota apagada em outro lugar;
- lixeira, outra aba.

**API** (4):
- chave;
- 201/200/409 e sobrescrever indo para o histórico;
- erros de parâmetro, lixeira.

**Interface** (8), em jsdom contra o servidor real:
- estado "Salvando…" → "Salva", e queda de rede com fila e reenvio;
- nota nova;
- mesclagem com aviso e conflito escolhendo a outra versão;
- histórico com diferença e restauração;
- lixeira com desfazer.

## Estrutura

```
server/shared/merge.js   diferença linha a linha e mesclagem de três vias (servidor e navegador)
server/notes.js          notas, versões, histórico e lixeira
server/app.js            API
src/sync.js              armazenamento local, fila, envio, nova tentativa, mesclagem e conflitos
src/main.js              interface
```

## Limitações

- A mesclagem é por linha: duas pessoas mexendo em palavras diferentes **da mesma linha** viram conflito (como no Git).
- Sem login por pessoa: a `API_KEY` protege o bloco inteiro.
- As notas são texto puro (sem formatação, imagens ou anexos).
- O que ficou na fila de um navegador só é enviado quando aquele navegador abrir o site com conexão.

## Licença

MIT
