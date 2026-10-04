# Desempenho e recuperação — 04/10/2026

Revisão focada no código da extensão. A conversa compartilhada não estava acessível. O backend e a latência autenticada de produção não foram avaliados nesta revisão.

## Alterações

- Persistência: grava somente as chaves de sessão que mudaram. Isso também evita eventos de armazenamento e renderizações do popup sem alteração de estado. O cache existe apenas na memória do worker e só avança depois de uma gravação bem-sucedida.
- Ícone: texto, título e cor são atualizados individualmente quando mudam. O primeiro estado de cada worker continua sendo aplicado, inclusive para remover posição antiga.
- Inicialização: preferências e opção de monitoramento são lidas em uma única chamada ao armazenamento local.
- HTTP: respostas recusadas por status ou tipo de conteúdo têm o corpo cancelado. Falhas no cancelamento preservam a classificação original, inclusive limite de tamanho e expiração de sessão.
- Recuperação: a publicação inicial passou para dentro do bloco protegido por `try/finally`. Uma falha de armazenamento não mantém a requisição rejeitada presa no monitor, impedindo consultas futuras.
- Preferências inválidas usam os padrões seguros. Alertas já consumidos reutilizam a lista de deduplicação, evitando criar arrays e um `Set` em cada resposta repetida.

Funções pequenas com responsabilidades explícitas separam persistência, apresentação do ícone e classificação HTTP. Limites possuem nomes, efeitos continuam serializados e testes exercitam falhas observáveis. Essas escolhas aplicam os princípios de clareza, responsabilidade única, simplicidade e feedback automatizado de *Clean Code* e *The Pragmatic Programmer*, sem introduzir dependências ou camadas adicionais.

## Evidências

| Cenário | Antes | Depois |
| --- | --- | --- |
| Dez GET_STATE desconectados, após inicialização | 10 gravações de sessão e 30 chamadas de atualização do ícone | Nenhuma gravação ou atualização adicional |
| Alterar apenas silenciamento após conexão | Regrava sessão interna e pública; atualiza texto, cor e título | Grava somente estado público; preserva ícone |
| Leitura do armazenamento local na inicialização | 2 chamadas | 1 chamada |
| Falha na primeira publicação de uma consulta | Requisição rejeitada permanece no monitor | Libera a requisição e permite recuperação |

Os números são contagens de operações em testes com APIs Chrome simuladas; não representam medição de CPU, bateria ou latência em produção. O armazenamento ainda recebe alterações reais, como horários de sincronização e dados novos. Os caches pressupõem que o worker seja o único escritor dessas chaves e do ícone, como no projeto atual.

A suíte original passou com 71 testes. A suíte ampliada tem 79 testes: aplicada ao código original, apresentou 7 falhas; aplicada às correções, passou integralmente. O relatório desta revisão está em [validation-performance.tap](validation-performance.tap). As verificações de manifest, imports locais, sintaxe e limites de segurança também passaram.

```sh
npm test
npm run check
```

Nesta revisão foram preservados os intervalos de consulta, Retry-After, ocultação de dados até revalidar a sessão, base silenciosa e isolamento de conta. O intervalo foi alterado posteriormente conforme [INTERVALO.md](INTERVALO.md). O WSS continua desativado. Instalação nativa em Chrome/Edge e homologação com contas reais continuam pendentes conforme [TESTES.md](TESTES.md). Não houve alteração do backend.
