# Diagnóstico verificado

Inspeção pública e aquisição do repositório em 02/10/2026; implementação e validação local concluídas em 03/10/2026. A pasta de trabalho estava vazia, exceto pelo Git, sem documentação anterior ou `AGENTS.md` encontrado.

## Fontes e limites

- URL fornecida: `https://pulso-fila-atendimento.isadoracarolinefreit.chatgpt.site/`; redireciona a sessão disponível para `/login`.
- Tela observada: **Metre — Fila de atendimento**, login e senha individuais. Cor de ação `#c2461a`, fundo `#f7f9fa`; logotipo público `/metre-logo.png`, reutilizado localmente. A extensão não carrega fontes ou imagens remotas.
- JavaScript publicado analisado: `index-Du5ybC-8.js`, `use-queue-BRoozHMC.js`, `login-client-hXriHaQL.js`, `dashboard-client-gSf-JMKI.js` em `/_next/static/chunks/`. O módulo publicado de fila usa consulta a cada **10 segundos**, quando a página está visível, timeout de 12 segundos e atualização ao recuperar foco.
- Repositório fornecido pelo usuário: [bruno02034/metre-fila-atendimento](https://github.com/bruno02034/metre-fila-atendimento), revisão **40c0b1b2f44736ffda98c7b354c79c7f8875f24f**. O hook dessa revisão usa **5 segundos**, portanto não foi presumido que GitHub e implantação sejam idênticos.
- As consultas anônimas a `/api/auth/me`, `/api/queue` e `/api/queue/stream` retornaram **401**, JSON “Sua sessão expirou. Entre novamente.”, servidor `cloudflare`. Nenhum payload autenticado foi obtido.
- O ID de projeto foi lido de `.openai/hosting.json`; `get_site` retornou `Sites project not found`. Não foi possível inspecionar bindings efetivos, versão implantada, limites ou publicar alterações por essa conexão.

## Contratos existentes

| Recurso | Evidência | Uso na extensão |
| --- | --- | --- |
| `POST /api/auth/login` | Cliente envia `{login,password}`; servidor cria cookie | Login continua exclusivamente no site |
| `GET /api/auth/me` | Rota e 401 verificados | Não necessário para cada consulta; identidade vem do snapshot |
| `GET /api/queue` | `requireSession`, `recordPresence`, `getSnapshot`, `queueViewForUser` | Única API de dados usada pelo pacote |
| `POST /api/queue` | Comandos com versão e autorização no servidor | Não usado; a extensão não muda a operação |
| `POST /api/auth/logout` | `assertSameOrigin` e encerramento de sessão | Não usado pelo worker de outra origem; sair da extensão é local |
| `POST /api/alerts/ack` | Reconhecimento por usuário e sequência | Não usado automaticamente; notificar não equivale a reconhecer |
| `POST /api/presence` | Atualiza presença do usuário | Não chamado separadamente; GET da fila já registra presença |
| `GET /api/queue/stream` | Rota SSE com um único evento e fechamento | Não usado como canal contínuo |

Código de referência: [tipos](https://github.com/bruno02034/metre-fila-atendimento/blob/40c0b1b2f44736ffda98c7b354c79c7f8875f24f/lib/types.ts), [fila HTTP](https://github.com/bruno02034/metre-fila-atendimento/blob/40c0b1b2f44736ffda98c7b354c79c7f8875f24f/app/api/queue/route.ts), [autenticação e autorização](https://github.com/bruno02034/metre-fila-atendimento/blob/40c0b1b2f44736ffda98c7b354c79c7f8875f24f/lib/auth-store.ts).

`QueueView` inclui `viewer.id`, `viewer.agentId`, `version`, `agents[].queuePosition`, `agents[].status`, `turn.sequence` e `turnAlert`. O adaptador guarda somente o ID da conta para isolamento, a projeção do próprio agente, versão e chaves recentes de alerta. Nome, login, lista da equipe, tickets e histórico não são armazenados.

A posição é **fixa** e o ciclo avança por um cursor. `queuePosition + 1` é a posição oficial exibida no cabeçalho do site. Os quatro status são `available`, `busy`, `paused`, `away`. O alerta é definido no backend por correspondência com o próximo agente efetivo, disponibilidade e ausência de reconhecimento da sequência. A extensão usa o booleano oficial; não reimplementa essas regras.

## Autenticação e autorização

O código usa sessão de oito horas em cookie `metre_session`, com `HttpOnly`, `Secure`, `SameSite=Lax`; apenas o hash do token fica em D1. Não há fluxo OAuth para a extensão nessa revisão. O pacote usa `fetch` com `credentials: 'include'` e permissão somente para a origem do site. Não acessa a API de cookies nem recebe credenciais.

Requisições de extensões com permissão de host podem ser tratadas como same-site, mas configurações de cookies e políticas do navegador ainda influenciam o resultado. A compatibilidade autenticada precisa ser homologada em ambos os navegadores. [Comportamento documentado pelo Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies).

`queueViewForUser` filtra eventos e devoluções por usuário/perfil, calcula o alerta individual e mantém a fila coletiva que o painel existente autoriza consultar. Filtrar a projeção no cliente reduz armazenamento; não substitui autorização do servidor. Um endpoint mínimo exclusivo da extensão é recomendado para evitar transmitir campos de equipe e histórico desnecessários.

## Tempo real e hospedagem

A documentação do repositório diz que clientes recebem SSE, porém a [implementação de stream](https://github.com/bruno02034/metre-fila-atendimento/blob/40c0b1b2f44736ffda98c7b354c79c7f8875f24f/app/api/queue/stream/route.ts) faz apenas:

```text
autenticar → registrar presença → enviar "event: queue-change / data: {}" → fechar
```

Não há assinatura de mudanças, IDs de evento, heartbeat, replay ou versão nesse stream. Reconectá-lo repetidamente seria consulta disfarçada de SSE, sem resolver a meta de dois segundos.

`package.json`, `vite.config.ts`, `db/env.d.ts` e `.openai/hosting.json` confirmam código para **Vinext/React em Cloudflare Workers**, com **D1 (DB)** e sem binding declarado de Durable Objects ou broker. Cloudflare Workers suporta WebSocket como plataforma; isso não confirma que o gateway do Site, seus bindings e o plano atual aceitem a arquitetura proposta. [Workers WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/).

A solução ativa é o fallback explícito de 30 segundos, mais conservador que a consulta usada pelo site. O canal WSS proposto exige validação de publicação e dos recursos de distribuição. Nenhum endpoint WSS foi presumido ou inserido nas permissões.
