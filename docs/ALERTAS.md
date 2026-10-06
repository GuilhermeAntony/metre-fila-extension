# Conexão e alertas — 06/10/2026

Versão 0.2.0. A consulta periódica continua independente da aba do Metre e do popup. O timer de 10 segundos, alarmes de recuperação, proteção contra consultas simultâneas e pausas do servidor foram preservados.

## Alterações

- Abrir o popup durante o intervalo entre consultas não força mais o estado “Reconectando” nem esconde a posição. Consultas normais em segundo plano mantêm a indicação validada até o resultado; falhas confirmadas ocultam dados da fila.
- Falhas de sincronização mostram uma faixa vermelha destacada e fixa durante rolagem, com explicação e botão para abrir o Metre. O ícone mostra `!`. Expiração limpa dados pessoais e exige login/conexão novamente.
- A chamada mostra “É SUA VEZ DE ATENDER!” em uma faixa verde destacada e `VEZ` no ícone.
- Notificações de chamada e conexão usam prioridade alta e `requireInteraction`. Sua permanência depende do suporte e das configurações do sistema operacional.
- O áudio é um WAV local, reproduzido em documento offscreen com motivo `AUDIO_PLAYBACK`, conforme a [documentação do Chrome](https://developer.chrome.com/docs/extensions/reference/api/offscreen). O documento não consulta a fila, não acessa credenciais e não é usado para manter o worker artificialmente ativo.
- O botão “Ativar notificações e som” pede a permissão opcional no gesto do usuário e ativa chamadas e falhas de conexão. Há botão “Testar som”. “Silenciar todos os alertas” também interrompe o áudio em andamento.
- Uma falha temporária avisa uma vez por episódio, inclusive após suspensão do worker. Reconexão limpa o aviso anterior; uma nova queda pode avisar novamente. Expiração e incompatibilidade geram avisos específicos.

## Validação

`npm test`: **92 testes aprovados**. `npm run check` e `git diff --check`: aprovados. Relatório: [validation-alerts.tap](validation-alerts.tap).

Chrome for Testing 151, perfil temporário isolado, com o código real da extensão e respostas sintéticas para a API: ativação das preferências; resposta bem-sucedida do documento offscreen após `Audio.play()`; reabertura do painel preservando a conexão; chamada após fechar o painel com badge `VEZ`; tentativa de notificação persistente; falha de rede com faixa visível, badge `!` e posição oculta; nenhum erro JavaScript; sem overflow horizontal em 380 px. As capturas da chamada e da falha foram inspecionadas visualmente.

Apenas na cópia temporária de QA, `notifications` foi movida de permissão opcional para obrigatória para evitar o diálogo nativo de autorização em modo headless. O pacote entregue mantém a permissão opcional. Esse ambiente não exibiu notificações nativas do sistema operacional; a tentativa de envio foi verificada, assim como o início de reprodução pela API, sem confirmar audibilidade dos alto-falantes.

Não houve login em conta real nem validação autenticada no site publicado. A causa de uma rejeição de sessão ao sair da aba ainda não foi comprovada. A extensão não contorna expiração, políticas de cookies ou negação de acesso. Recarregar a extensão instalada e permitir notificações no navegador/sistema é necessário para testar a entrega real.
