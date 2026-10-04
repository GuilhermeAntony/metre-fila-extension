# Atualização de 10 segundos

Implementada em 04/10/2026. Substitui o intervalo normal de 30 segundos descrito nos relatórios anteriores.

- Após uma consulta bem-sucedida, o worker agenda uma única próxima consulta para 10 segundos depois. O tempo da requisição soma-se ao intervalo; não há consultas simultâneas nem tentativas de compensar intervalos perdidos.
- Um `PollTimer` isolado cuida somente do prazo e cancelamento. O monitor continua responsável pela sessão, limites de frequência, dados e notificações. Tanto o temporizador quanto os alarmes usam a mesma função `refreshIfDue`.
- Os alarmes permanecem em 30 segundos ou mais para recuperar o worker caso o navegador o suspenda. Um temporizador em memória não sobrevive à suspensão. Não há mecanismo artificial para manter o worker vivo.
- Falhas continuam usando backoff de pelo menos 30 segundos; `Retry-After` pode impor um prazo maior. O temporizador suporta prazos longos sem estourar a capacidade de `setTimeout`.
- Desconectar ou invalidar a sessão cancela o temporizador e os alarmes. Callbacks antigos são ignorados. A preferência de monitoramento e a recuperação após reinício permanecem iguais.

As constantes em `extension/config.js` separam o intervalo normal de consulta do intervalo de recuperação. A separação de responsabilidades, a extração de um componente pequeno com relógio injetável e os testes de comportamento aplicam princípios de Clean Code, Refactoring e The Pragmatic Programmer.

## Validação e limites

85 testes aprovados e `npm run check` aprovado. Novos testes cobrem consultas em 10 segundos sem popup, concorrência com alarmes e requisições lentas, pausa em erros, cancelamento, callbacks antigos, prazos longos e retomada atrasada sem rajadas. Relatório: [validation-interval.tap](validation-interval.tap).

São testes com relógios e APIs simulados, não homologação autenticada de Chrome/Edge. Sob respostas rápidas, a frequência sobe de aproximadamente duas para seis consultas por minuto por extensão ativa. A API existente também registra presença; o efeito de múltiplas instalações sobre a carga do backend precisa ser observado em homologação. Não foram alterados o backend ou suas regras.

O intervalo é uma meta de agendamento, não um SLA: suspensão do worker/computador, navegador encerrado, rede lenta e pausas do servidor podem aumentá-lo. Não é tempo real via WSS.

Fontes oficiais consultadas:

- [Chrome alarms](https://developer.chrome.com/docs/extensions/reference/api/alarms): alarmes têm mínimo de 30 segundos e podem atrasar; o modo sem compactação possui uma exceção de depuração que não deve fundamentar garantias de produção.
- [Ciclo de vida do service worker](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle): o worker pode ser encerrado e precisa recuperar seu estado.
