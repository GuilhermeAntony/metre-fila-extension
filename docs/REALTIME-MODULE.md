# Canal WSS preparado, sem endpoint configurado

O arquivo `extension/lib/realtime.js` é um componente para uma **integração futura**. Ele não é importado para ativar WSS, não tem endpoint padrão e não cria conexões ao ser carregado. Os testes usam exclusivamente um transporte falso em memória e o domínio reservado `example.test`. Nada neste documento comprova suporte WSS na hospedagem atual.

O contrato abaixo é uma proposta a implementar e validar no backend. Não confundir os nomes dos frames com APIs já disponíveis no site. O enum `available`, `busy`, `paused`, `away` acompanha os status reais encontrados no código público; a interpretação de `position` deve preservar a posição fixa de ordem do sistema (`queuePosition + 1`), sem apresentá-la como contagem de pessoas à frente ou tempo de espera.

## API do módulo

```js
import { RealtimeChannel } from './lib/realtime.js';

// Exemplo de integração, não é configuração executável nem endpoint real.
const channel = new RealtimeChannel({
  url: validatedConfiguration.wssUrl,
  allowedOrigin: validatedConfiguration.wssOrigin,
  expectedSubject: authorizedSession.opaqueSubject,
  authenticate: async () => obtainShortLivedExtensionToken(),
  getResumeVersion: () => currentSession.version ?? null,
  onSnapshot: frame => enqueueAuthoritativeSnapshot(frame),
  onEvent: frame => enqueueAuthoritativeEvent(frame),
  onStatus: ({ state, reason, attempt, retryInMs }) => updateTransportStatus({ state, reason, attempt, retryInMs }),
  onExpired: () => clearSessionAndPersonalData(),
});
```

- `start()`: inicia; chamadas repetidas são idempotentes.
- `stop()`: fecha o socket, cancela timers/reconexões e limpa versão, IDs recentes e a identidade recebida. A configuração `expectedSubject` pertence à instância; ao sair ou trocar de conta, descarte a instância e crie outra após nova autenticação. O chamador também precisa limpar seus dados armazenados, badge e notificações.
- `requestSnapshot()`: solicita estado atual e bloqueia novos eventos até a resposta; retorna `false` se não existir conexão autenticada.
- `setOnline(boolean)`: sinal de conectividade do chamador. Offline fecha a conexão e cancela tentativas; online reconecta e solicita snapshot.

`authenticate` retorna uma string com token **curto, limitado à sessão da extensão e emitido pelo servidor**. O módulo não implementa um emissor de token e não lê cookies, armazenamento da página, senhas ou credenciais administrativas. Um erro com `code: 'SESSION_EXPIRED'` encerra a sessão; outros erros são tratados como transitórios. Token vazio/malformado também encerra a sessão.

`expectedSubject` deve vir de autenticação autorizada no servidor. Sempre forneça `allowedOrigin` a partir de configuração confiável, com origem exata `wss://...` validada; o módulo também rejeita HTTP, WS, usuário/senha na URL, query e fragmento. A aplicação precisa configurar CSP e `host_permissions` somente depois de verificar o domínio efetivamente usado.

`getResumeVersion` e callbacks são síncronos. Se o chamador precisar gravar estado de forma assíncrona, deve enfileirar as operações na mesma ordem, verificar a identidade da sessão e não permitir que gravações da conta anterior atinjam a nova. A versão persistida precisa pertencer ao mesmo `expectedSubject`; nunca reutilize versão entre contas ou sessões incompatíveis.

Estados reportados: `idle`, `connecting`, `connected`, `reconnecting`, `offline`, `expired`. `reason` é um código fixo sem dados pessoais; nenhum erro bruto ou token é registrado.

## Protocolo proposto, versão 1

Após abrir o WSS, o cliente envia primeiro:

```json
{"type":"authenticate","protocol":1,"token":"TOKEN_CURTO_EMITIDO_PELO_SERVIDOR"}
```

Em seguida, solicita snapshot. `afterVersion` é a maior versão já aceita para a mesma conta ou `null` na primeira conexão:

```json
{"type":"snapshot_request","protocol":1,"afterVersion":null}
```

O servidor deve validar autenticação **antes** de responder a qualquer pedido de dados. Deve ignorar qualquer tentativa de selecionar usuário, agente, tenant ou fila sem autorização. A identidade `subject` deve ser opaca, atrelada à sessão autenticada e estável durante a assinatura. Não basta confiar na validação do cliente.

Resposta autoritativa de exemplo **sintético**:

```json
{
  "type":"snapshot",
  "eventId":"synthetic-event-40",
  "version":40,
  "subject":"synthetic-authorized-subject",
  "occurredAt":"2026-10-02T15:00:00.000Z",
  "data":{
    "position":3,
    "status":"available",
    "shouldAlert":false,
    "alertKey":null
  }
}
```

Depois do snapshot, cada mudança usa a mesma estrutura com `type: 'event'`, nova versão e novo `eventId`. Cada frame carrega o **estado completo** desse usuário: não é um patch. Isso permite saltos de versão sem construir um estado parcial. Eventos recebidos antes do snapshot são descartados; o servidor deve produzir uma assinatura consistente, estabelecendo o ponto do snapshot e entregando todas as mudanças posteriores em ordem. Em reconexão, deve sempre responder snapshot, inclusive quando `afterVersion` já for atual.

- `version`: inteiro seguro não negativo, monotônico para o mesmo `subject`; não pode reiniciar em reconexão. Uma reinicialização de versões exige uma nova sessão identificável e limpeza do cache do cliente.
- `eventId` e `subject`: strings não vazias de até 256 caracteres, sem controles.
- `position`: inteiro seguro maior ou igual a 1 ou `null`.
- `status`: um dos quatro status reais acima, ou `null` quando não houver agente associado. Sem agente, `position` e `alertKey` são `null` e `shouldAlert` é `false`.
- `shouldAlert`: booleano calculado no servidor a partir das regras reais. O cliente não infere chamada a partir de posição ou status.
- `alertKey`: string opaca de até 256 caracteres identificando o turno/chamada, ou `null`. É obrigatória quando `shouldAlert` for `true`. O chamador deve deduplicar notificações por chave e conta, inclusive em snapshots repetidos ou retorno da conexão.
- `occurredAt`: timestamp ISO/RFC3339 válido, com fuso. O módulo não produz estimativas de espera.

Heartbeat de aplicação:

```json
{"type":"ping","protocol":1,"nonce":"NONCE_DO_CLIENTE"}
{"type":"pong","nonce":"MESMO_NONCE"}
```

O cliente agenda heartbeat a cada 20 segundos e exige resposta em até 45 segundos. Só um `pong` com o nonce pendente comprova resposta. Mantém no máximo um ping pendente. Suspensão que atrase os timers além do limite invalida a conexão na retomada. O servidor precisa suportar esses frames; ping/pong de controle nativo do WebSocket não substitui este contrato de aplicação.

Expiração/revogação: o servidor envia `{"type":"session_expired"}` ou fecha com código `4401`/`4403`. O cliente encerra sem reconectar até uma nova ação de autenticação. Troca inesperada de `subject` também encerra antes de entregar o frame ao consumidor.

## Recuperação, armazenamento e Manifest V3

Conexão, obtenção de token e espera pelo snapshot têm limite de 15 segundos cada. Falhas usam backoff exponencial com jitter entre 50% e 100% do atraso-base; base de 1 segundo, teto de 60 segundos. O contador é reiniciado após snapshot válido. URLs e conteúdo bruto de frames não são registrados. Frames inválidos ou maiores que 65.536 caracteres fecham o canal e provocam recuperação.

O módulo não depende do popup, de DOM, de uma aba aberta nem de recarregamento de página. Um service worker pode hospedá-lo. Ainda assim, o worker pode ser encerrado e os timers comuns não o ressuscitam. Para habilitar este canal em produção, a integração deve usar `chrome.alarms` como mecanismo de recuperação, reconstruir o canal na ativação do worker, restaurar apenas estado da mesma sessão com `chrome.storage.session`, reautenticar e pedir snapshot. A instância sozinha não oferece recuperação após reinício do processo.

Durante encerramento do navegador ou suspensão do computador não há entrega em tempo real. Na retomada, somente o novo snapshot autoritativo permite considerar o estado atual. Reinício completo que apague um token de delegação exigirá sua renovação autorizada. O fallback periódico atual pode retomar com o cookie válido enviado pelo próprio navegador, guardando somente a preferência não pessoal de monitorar. Revogação e autorização continuam sendo responsabilidades do backend.

## Evidência e limites dos testes

`node --test tests/realtime.test.js` executa testes determinísticos com socket e relógio em memória, cobrindo: carregamento inerte; validação WSS; token fora da URL; snapshot inicial; eventos repetidos/antigos; reconexão; atualização manual; backoff; heartbeat; internet interrompida; suspensão; expiração; troca de conta; callbacks antigos; logout durante autenticação; limpeza de timers; retomada com versão; timeouts; validação de payloads e encerramento por callback.

Esses testes exercitam o protocolo proposto e a lógica do módulo. Não comprovam backend funcionando, autorização real, entrega de notificações do sistema operacional, comportamento nativo com popup fechado/reinício do navegador, suporte WSS da hospedagem ou latência de rede. A meta de até 2 segundos deve ser medida **após** integração real, entre commit da alteração no servidor e aplicação no cliente, com relógios sincronizados e percentis documentados. Nenhum valor sintético deve ser divulgado como medição da fila real.
