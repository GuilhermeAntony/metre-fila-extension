# Integração existente e mudanças necessárias

## Arquitetura entregue

```mermaid
flowchart LR
  P[Popup Metre] -->|mensagens validadas| W[Service worker MV3]
  A[Alarmes do navegador] --> W
  W -->|HTTPS GET com sessão do navegador| Q[API existente /api/queue]
  Q --> S[requireSession e queueViewForUser]
  S --> D[(D1 oficial)]
  W --> M[Estado mínimo em storage.session]
  W --> B[Badge e notificações opcionais]
```

O popup apresenta estado e envia comandos; não realiza a conexão. Consultas automáticas têm intervalo mínimo de 30 segundos e não dependem da página ou popup abertos. O worker recria seus alarmes quando ativado. Consulta manual tem limite mínimo de 10 segundos. Timeout de rede é 12 segundos. Falhas recebem espera exponencial com jitter, limitada a 15 minutos, exceto um `Retry-After` maior exigido pelo servidor.

Snapshots antigos ou contraditórios na mesma versão são descartados. Reconhecimento de alerta (`true` → `false`, mesma chave) é permitido sem incremento da versão da fila, porque o backend registra o reconhecimento separadamente. Não se aceita reintroduzir uma chamada antiga na mesma versão. Mudanças da identidade limpam o estado.

## Contrato atual consumido

Este é o subconjunto do contrato **existente**, confirmado em `lib/types.ts`, `app/api/queue/route.ts` e `lib/auth-store.ts` na revisão indicada no diagnóstico:

```typescript
type QueueViewConsumed = {
  version: number;                 // inteiro não negativo
  viewer: { id: string; agentId: string | null; role: 'support' | 'admin' };
  agents: Array<{
    id: string;
    queuePosition: number;          // índice da ordem fixa, base zero
    status: 'available' | 'busy' | 'paused' | 'away';
  }>;
  turnAlert: { key: string | null; shouldAlert: boolean };
};
```

Somente o agente com `id === viewer.agentId` é projetado. A resposta completa é descartada após validação, não persistida. O ID da conta não é mostrado no popup nem enviado em notificações. Um administrador sem agente recebe posição/status indisponíveis. Payload incompatível interrompe a integração, sem substituir por dados fictícios.

## Mudança mínima de dados no backend

Recomendação para uma próxima publicação: adicionar uma rota específica de leitura para extensão, cujo nome deverá ser definido e confirmado na implantação. Ela deve reutilizar `requireSession`, `getSnapshot` e `queueViewForUser`; não aceitar um `userId` do cliente como autoridade. Retornar apenas a projeção individual abaixo, mantendo o D1 como fonte oficial:

```typescript
// PROPOSTA: ainda não é uma API publicada, nem usada pelo pacote atual.
type ExtensionSnapshot = {
  subject: string;                 // identidade opaca derivada da sessão
  version: number;                 // revisão de entrega, não só versão de comandos
  eventId: string;
  occurredAt: string;              // timestamp de commit/alteração, não hora da consulta
  data: {
    position: number | null;       // queuePosition + 1, posição fixa
    status: 'available' | 'busy' | 'paused' | 'away' | null;
    shouldAlert: boolean;
    alertKey: string | null;
  };
};
```

A revisão de entrega deve avançar também em reconhecimento de alerta, mudança de vínculo de conta, autorização e demais alterações observáveis que não incrementem `queue_state.version`. O contrato WSS implementado usa frames completos, evitando patches parciais e permitindo saltos de versão.

Presença deve ter semântica explícita: o monitor atual registra presença porque reutiliza a API do painel. Se isso mudar, a equipe deve definir heartbeat autenticado e seu efeito sem alterar silenciosamente elegibilidade ou ordem.

## Mudança mínima para eventos contínuos

1. Confirmar que o gateway da hospedagem permite upgrade WebSocket e que há um mecanismo compartilhado de distribuição. A infraestrutura declarada hoje só inclui D1. Uma lista de sockets em memória de um Worker isolado não distribui mudanças entre instâncias.
2. Publicar a alteração após o commit de cada comando/transição/ack administrativo relevante, usando uma outbox transacional ou mecanismo equivalente. O ID de evento deve ser único, e a versão monotônica por assinatura. Falha de distribuição não pode reverter uma operação já confirmada nem perder silenciosamente sua publicação.
3. Autorizar cada conexão no servidor pela sessão válida, vincular a um único usuário e entregar apenas a projeção permitida. Revalidar revogação, desativação, expiração e troca de conta durante a conexão; não apenas no handshake.
4. Abrir uma assinatura consistente: capturar o snapshot na versão V, preservar as mudanças posteriores durante essa captura, enviar o snapshot primeiro e os eventos completos posteriores depois. Na reconexão, sempre enviar estado atual antes de continuar, mesmo com cursor recebido.
5. Responder ao heartbeat de aplicação de 20 segundos e fechar conexões inválidas. Aplicar limites por usuário/instalação e backoff. Não usar recarregamento de página, scraping nem conexão SSE que feche imediatamente.

WSS é a preferência para a integração futura porque o Chrome documenta que mensagens WebSocket renovam a atividade do worker a partir da versão 116. O canal implementado exige snapshot, validação de versão/IDs, heartbeat e reconexão com jitter. O worker deverá instanciá-lo, persistir estado mínimo e reconstruí-lo via alarmes. [WebSocket em extensões](https://developer.chrome.com/docs/extensions/how-to/web-platform/websockets), [ciclo de vida MV3](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle).

SSE pode ser escolhido se um serviço SSE contínuo for efetivamente suportado; exige comprovar duração da conexão no worker, heartbeat, IDs, retomada e autorização contínua. Não há essa implementação no repositório analisado, e não foi assumida uma garantia de vida do worker equivalente ao WebSocket. Não usar documento offscreen apenas para contornar o ciclo de vida.

## Autenticação proposta para o canal

A sessão do site deve continuar oficial. Se WSS usar cookie enviado automaticamente pelo navegador, verificar também `Origin`, o ID permitido da extensão e as políticas dos dois navegadores. Não extrair cookies. O componente WSS entregue espera uma credencial de delegação no primeiro frame; para usá-lo sem alteração, o backend precisa emitir um token curto, de uso/escopo limitado e vinculado à sessão corrente.

Um fluxo de delegação compatível com o login existente pode oferecer, no próprio site, consentimento de conexão da extensão; gerar código descartável vinculado ao desafio PKCE S256, instalação, usuário e sessão; trocar o código por token curto com `queue:read:self`; guardar somente o hash no servidor; revogar em logout/expiração/desativação; impedir replay e tentativas excessivas. Código, token e desafio não devem aparecer em logs. Redirecionamentos e origens devem ser allowlisted, nunca arbitrários. Não adicionar `client_secret` a um cliente público.

Isso é **proposta**, não capacidade atual nem autenticação já implementada. `identity` e permissões de novas origens não foram adicionadas. Se houver adoção de OAuth, confirmar o provedor e registrar os redirects antes de usar `identity.launchWebAuthFlow`. Chrome e Edge suportam esse fluxo; `identity.getAuthToken` não é uma alternativa compatível com Edge. [Chrome Identity](https://developer.chrome.com/docs/extensions/reference/api/identity), [APIs Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/api-support).

## Hospedagem: confirmado e pendente

Confirmado no código: Workers/Vinext, D1, HTTPS e handler SSE finito. Confirmado na plataforma Cloudflare: suporte a WebSocket e Durable Objects com distribuição/hibernação. [Workers](https://developers.cloudflare.com/workers/runtime-apis/websockets/), [Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/websockets/).

**Não confirmado neste Site:** encaminhamento WSS pelo gateway, bindings/migrações de Durable Objects, broker, limites de conexão, disponibilidade do plano, custos, configuração atual de cookies/CORS e permissão de publicação. O conector não acessou o projeto. Não há `durable_objects` no `vite.config.ts`/hosting consultados, nem domínio de API adicional autorizado. Portanto, não é possível declarar essa arquitetura publicada ou suportada pelo Site específico sem validação do responsável pela hospedagem.

Se a hospedagem não aceitar os recursos, manter o modo periódico explícito ou prover um serviço autenticado suportado. Adicionar um domínio de API exige verificar o serviço e restringir `host_permissions`/CSP à origem exata. Não incluir curinga de domínios.

## Ativação e aceite

O proprietário deve disponibilizar a publicação/homologação e duas contas de teste com escopos conhecidos. Validar o contrato mínimo, autorização entre contas, revogação e suporte de transporte. Só então conectar `RealtimeChannel` ao worker, atualizar as permissões verificadas, preservar fallback e medir o resultado. Não basta mudar `REALTIME_VERIFIED`.

A API e o protocolo detalhados do componente estão em [REALTIME-MODULE.md](REALTIME-MODULE.md). Os critérios de latência e a matriz de homologação estão em [TESTES.md](TESTES.md).

## Rotação oficial no popup

A extensão aceita o campo opcional `rotation` no GET autenticado de `/api/queue`. O [PR da fila oficial](https://github.com/bruno02034/metre-fila-atendimento/pull/1) foi integrado à branch `main`. Ele inclui uma migração D1 e reutiliza a busca de elegibilidade do servidor.

```typescript
type RotationAgent = { id: string; name: string };
type QueueRotation = {
  current: RotationAgent | null;
  next: RotationAgent | null;
  previous: RotationAgent | null;
};
```

- `current` é quem tem a vez efetiva. `next` é quem seria chamado depois de avançar o cursor, conforme a disponibilidade no momento da consulta. Quando só uma pessoa está elegível, a rotação oficial pode voltar à mesma pessoa.
- `previous` registra quem teve a vez imediatamente anterior, inclusive quando essa vez terminou em pulo. O histórico começa na ativação da mudança. Quando a fila fica sem ninguém elegível, a última vez efetiva continua registrada.
- O popup mostra “Indisponível” enquanto o servidor não entrega a rotação. Quando o servidor confirma um campo vazio, o popup distingue ausência de vez atual, próximo elegível e vez anterior registrada.
- O indicador “PRÓX” aparece quando o agente conectado será chamado depois de outra pessoa. A opção “Quando eu for o próximo” dispara um aviso quando uma atualização confirma essa transição. O primeiro carregamento é silencioso. A atualização periódica pode deixar passar transições que ocorram entre duas consultas.
- A extensão guarda os nomes da rotação e o indicador pessoal apenas na sessão do navegador. A preferência do aviso é guardada localmente.

Na hospedagem oficial, executar a migração `0004_queue_rotation` conforme o procedimento de implantação e publicar o servidor. A homologação com sessão autenticada deve verificar passagem de vez, pulo, mudança de disponibilidade, devolução e retorno após um intervalo sem pessoas elegíveis.
