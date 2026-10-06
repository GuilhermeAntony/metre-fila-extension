# Validação e limites da entrega

Atualização de 06/10/2026: versão 0.2.0 com **92 testes aprovados**, avisos de conexão e som em segundo plano. Ver [ALERTAS.md](ALERTAS.md) para a validação no navegador e os limites de homologação.

Atualização de 04/10/2026: a revisão de desempenho passou em **79 testes**, com relatório em [validation-performance.tap](validation-performance.tap) e detalhes em [DESEMPENHO.md](DESEMPENHO.md). A atualização posterior para 10 segundos passou em **85 testes**, registrada em [INTERVALO.md](INTERVALO.md) e [validation-interval.tap](validation-interval.tap). Os resultados abaixo documentam a entrega original de 03/10 e suas limitações de homologação.

Data: 03/10/2026. Runtime local: Node.js 24.19.0, Windows. A suíte usa `node:test`, sem dependências instaladas. Os dados sintéticos aparecem somente nos testes e estão identificados como fixtures; não são empacotados como dados de produção.

## Resultado automatizado

**71 testes aprovados, zero falhas** na validação final desta versão. O relatório reproduzível fica em `validation.tap`. Executar:

```powershell
node scripts/check.mjs
node --test tests/*.test.js
```

| Área | O que foi exercitado | Ambiente/evidência |
| --- | --- | --- |
| API existente | URL fixa, GET, envio de sessão pelo navegador, no-store, redirecionamento recusado, 401/403, Retry-After, falha de rede, JSON/contrato inválido e limite de tamanho | `tests/api.test.js`, HTTP substituído por fixtures |
| Dados e privacidade | Projeção do próprio agente, conta por `viewer.id`, contas compartilhando agente, administrador sem posição, status reais, remoção de nomes/equipe/histórico | `tests/protocol.test.js` |
| Mudanças | Posição/status, chamada oficial, base inicial silenciosa, deduplicação, silêncio, mudança fora de ordem, conflito de versão e reconhecimento sem mudar versão | `tests/monitor.test.js` |
| Concorrência | Saída durante HTTP, cancelamento durante gravação, resposta atrasada, connect/disconnect concorrentes, alarme que não pode reaparecer depois da saída | `tests/monitor.test.js` |
| Ciclo de vida | Monitor sem popup, restauração do worker, sessão vazia após reinício, perda/retorno da rede e expiração | Máquina de estados com relógio controlado |
| Service worker real do pacote | Listeners, origem das mensagens, invalidação no login, badge, notificações opcionais, alarmes, retomada após reinício, preferência não pessoal em disco | `tests/background.test.js` importa o `background.js` real com APIs Chrome substituídas |
| Canal WSS futuro | Snapshot antes de evento, duplicatas/versões antigas, conta divergente, heartbeat/pong, timeout, jitter, suspensão, logout durante autenticação, payload malformado | `tests/realtime.test.js`, socket e relógio em memória; **21 dos 71 testes**, módulo inativo no pacote |
| Pacote | Manifest V3, permissões mínimas/exatas, arquivos existentes, imports locais, sintaxe, ausência de APIs de extração de cookie, código remoto e logs no runtime | `scripts/check.mjs` |

Esses testes verificam comportamento de código, não equivalem a instalação nativa ou a contas reais de produção. A suíte não acessa a fila real nem gera ações de atendimento.

## Inspeções efetivamente realizadas

- Site aberto em navegador: tela de login, marca, cores e logo verificados; nenhum login foi preenchido.
- APIs reais `/api/auth/me`, `/api/queue`, `/api/queue/stream`: respostas anônimas 401 verificadas.
- Código-fonte público: revisão `40c0b1b2f44736ffda98c7b354c79c7f8875f24f`; autenticação, tipos, regras de fila, presença e fechamento imediato do SSE inspecionados.
- Painel em prévia local explicitamente sem dados: largura 380 px, sem overflow horizontal; conteúdo fechado de cerca de 580 px incluindo faixa adicional de prévia, abaixo do limite visual de 600 px. Preferências expansíveis com rolagem quando necessárias.
- Teclado: alternância de “Silenciar todos os alertas” por Space, foco e estado acessível verificados. Recusa de permissão no shim da prévia mantém a opção desmarcada e mostra mensagem em português. Nenhum erro/warning de console foi encontrado nessa inspeção.

## Latência: resultado e critério de aceite

**Meta de até 2 segundos com conexão ativa: não atingida/comprovada nesta entrega.** Não existe canal contínuo funcional na revisão do backend acessível. Não foi possível medir commit real → badge/notificação com sessão autenticada. Duração dos testes locais e tempo de resposta de um 401 não são latência da fila e não foram apresentados como tal.

O modo instalado consulta em intervalos de **30 segundos ou mais**, com timeout de 12 segundos e possíveis atrasos do navegador/servidor. Mudanças podem aparecer só na consulta seguinte e chamadas transitórias entre consultas podem não ser vistas. Esse modo não oferece SLA de dois segundos. O painel o identifica como **Atualização periódica**.

Após publicação do canal contínuo, medir pelo menos 100 mudanças autorizadas de teste, em Chrome e Edge, sem DevTools mantendo o worker vivo e com popup fechado:

1. Marcar no servidor o instante de commit de cada alteração/evento com relógio sincronizado. Não usar a hora em que um GET posterior foi respondido.
2. Correlacionar temporariamente o `eventId` opaco ao instante de aplicação do snapshot/evento e de conclusão de `setBadgeText` no cliente. Manter o teste sem nomes, senhas ou tokens nos logs.
3. Calcular `t_aplicação - t_commit` e publicar tamanho da amostra, mediana, p95, máximo, perdas, duplicatas, navegador, versão, rede e erro estimado de relógio. Meta: p95 ≤ 2.000 ms em conexão ativa normal; explicar qualquer amostra acima da meta.
4. Medir separadamente criação da notificação e apresentação pelo SO. O SO pode atrasar/ocultar alertas; não presumir que o retorno da API comprove visualização.
5. Repetir reconexão, suspensão e perda de rede como cenários separados; não esconder esses períodos dentro da estatística de conexão ativa.

## Homologação nativa ainda pendente

Necessita Chrome e Edge com a extensão carregada, sessão válida no mesmo perfil, duas contas de teste e acesso autorizado à implantação. Não realizada durante este trabalho:

| Cenário | Procedimento e resultado esperado |
| --- | --- |
| Login real | Conectar conta A pelo site; extensão consulta JSON e exibe somente posição/status de A |
| Chamada real | Alterar fila em ambiente de homologação; só receber aviso quando `shouldAlert` de A for verdadeiro |
| Conta B | Sair de A, entrar em B e reconectar; nenhum número/alerta/identificador de A pode permanecer em popup, badge ou storage |
| Mesmo agente, outra conta | Repetir com duas identidades distintas vinculadas ao mesmo agente; isolamento deve usar ID da conta |
| Sem popup/aba | Fechar popup e todas as abas do site; observar consultas/avisos somente pelo worker, com DevTools fechado |
| Internet interrompida | Interromper rede, esperar a próxima consulta/timeout; ocultar estado não confirmado, reconectar com snapshot e sem duplicar chamada |
| Sessão expirada/revogada | Expirar ou revogar no servidor; próximo 401/403 limpa dados, badge, notificações e alarmes |
| Reinício do worker | Encerrar worker pelo gerenciamento de extensões e acordá-lo por alarme; recuperar com leitura atual antes de exibir dados |
| Reinício do navegador | Sessão pessoal em memória desaparece; preferência de monitorar pode retomar com novo snapshot silencioso se o cookie do site for válido |
| Computador suspenso | Nenhum alerta durante suspensão; na retomada, revalidar o estado, sem assumir continuidade de timers |
| Cookies/políticas | Verificar envio da sessão e comportamento de 401 em ambos os navegadores sem reduzir proteções globais |
| Acessibilidade nativa | Tab/Shift+Tab/Space/Enter, leitor de tela, contraste e zoom; notificações permitidas/negadas pelo navegador/SO |
| Autorização servidor | Tentar acesso de B a dados/assinatura de A por requisição direta; servidor deve recusar, mesmo sem passar pelo cliente |
| Transporte futuro | Duplicatas, versões antigas, eventos antes de snapshot, revogação no socket e retomada; só então medir a meta de 2 segundos |

Os alarmes do Chromium têm intervalo mínimo de 30 segundos na versão 120+, podem atrasar e não acordam o computador. Worker suspenso pode retomar por alarme; navegador totalmente encerrado e computador suspenso não executam o monitor. [Documentação oficial de alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms).
