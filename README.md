# Metre — extensão para Chrome e Edge

Para instalar e começar: [guia rápido de uso](COMO-USAR.md).

Versão 0.1.0, entrega em 03/10/2026. Extensão Manifest V3 para o [site Metre](https://pulso-fila-atendimento.isadoracarolinefreit.chatgpt.site/), identificado inicialmente pelo endereço “pulso-fila-atendimento”. Preserva a marca, o logotipo, os quatro status e a **posição fixa** oficial do sistema.

## Estado da entrega

O pacote usa a API real `GET /api/queue`, com a sessão existente no mesmo navegador/perfil. Não contém dados demonstrativos, login próprio, senhas, tokens ou endpoints adivinhados. O modo disponível é **atualização periódica, 10 segundos após cada consulta bem-sucedida enquanto o worker estiver ativo**, inclusive com o popup e as abas do site fechados, enquanto o navegador está em execução. Se o worker for suspenso, alarmes de recuperação de 30 segundos ou mais retomam o acompanhamento; não há garantia de prazo exato.

**Tempo real em até 2 segundos ainda não está disponível.** No código do backend fornecido, `/api/queue/stream` envia um evento vazio e encerra. O componente WSS está implementado e testado isoladamente, mas desativado e sem endpoint configurado. Falta implementar/publicar o canal autenticado e medir sua latência real. Consulte [diagnóstico](docs/DIAGNOSTICO.md), [integração necessária](docs/INTEGRACAO.md) e [resultados dos testes](docs/TESTES.md).

A integração autenticada em produção ainda precisa de homologação com contas de teste. A sessão disponível durante o trabalho alcançou apenas a tela de login. Ter acesso ao repositório não forneceu acesso à conta de hospedagem: a consulta ao ID do Site retornou “project not found”. Esta entrega não altera o backend publicado.

## Instalação

Requer Chrome ou Edge baseado em Chromium 120 ou posterior. O ZIP é um pacote para instalação manual; não é um CRX assinado nem uma publicação nas lojas.

No [repositório da extensão](https://github.com/GuilhermeAntony/metre-fila-extension), use **Code → Download ZIP** e extraia o projeto. A pasta `extension` já está pronta para carregar no navegador, sem compilação. Os pacotes em `dist` são gerados localmente e não ficam versionados no GitHub.

1. Extraia o projeto baixado ou o pacote instalável `dist/metre-fila-chrome-edge-0.1.0.zip` em uma pasta permanente.
2. No Chrome, abra `chrome://extensions`. No Edge, abra `edge://extensions`.
3. Ative **Modo do desenvolvedor** e escolha **Carregar sem compactação**.
4. Selecione a pasta extraída que contém `manifest.json`. Também é possível selecionar diretamente a pasta `extension` deste projeto.
5. Fixe o ícone do Metre na barra do navegador.
6. Abra o site pelo botão da extensão e entre usando o login normal do sistema, no mesmo perfil do navegador.
7. Abra o popup e escolha **Conectar sessão do site**.
8. Expanda **Seus alertas** e habilite as notificações desejadas. A permissão do navegador só é solicitada nesse momento.

Guias oficiais: [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world), [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading).

## Uso

- **Sua posição fixa:** corresponde a `queuePosition + 1`, conforme o painel original. Não significa quantidade de pessoas à frente. A extensão não calcula tempo de espera.
- **Status do atendimento:** mostra o status do agente: Disponível, Ocupado, Pausado ou Ausente. Não representa duração nem andamento de um ticket. Conta administrativa sem agente não recebe posição ou status inventados.
- **Rotação oficial:** mostra a vez atual, o próximo elegível e a vez anterior quando a API fornece esses dados. O indicador **PRÓX** aparece quando você for o próximo. Para receber um aviso antecipado, ative **Quando eu for o próximo** em **Seus alertas**.
- **Chamada:** depende exclusivamente de `turnAlert.shouldAlert`, calculado no servidor. A primeira sincronização estabelece uma base silenciosa; chamadas já existentes aparecem no painel, sem repetir notificações antigas.
- **Mudanças na fila:** avisa sobre mudança da própria posição fixa ou status, quando habilitado. Movimentos de outros integrantes não geram alertas indiscriminados.
- **Silenciar:** suprime todos os avisos e consome suas chaves para que não sejam repetidos ao reativar o som/alerta. As notificações usam o comportamento de som do navegador/SO; não há áudio gerado em loop.
- **Atualizar:** consulta a API, com intervalo mínimo de 10 segundos e respeito ao `Retry-After` do servidor. Ao abrir o popup, dados guardados são ocultados até revalidar a sessão; se o intervalo ainda não terminou, a interface informa a espera.
- **Sair da extensão:** cancela consultas e alarmes, remove estado pessoal, badge e notificações. A sessão do site continua independente; para encerrá-la, use **Sair** no próprio site.

O botão **Ativar notificações e som** habilita avisos de chamada e falha de conexão. O áudio local usa um documento oculto com a API [offscreen do Chrome](https://developer.chrome.com/docs/extensions/reference/api/offscreen), funcionando sem o popup aberto. O ícone mostra **VEZ** na chamada e **!** em falhas; as consultas normais não apagam mais a posição.

Conectar também registra presença no Metre, pois a API existente executa `recordPresence` ao consultar a fila. A extensão não altera status, retira atendimento, pula a vez nem reconhece alertas no servidor.

O monitoramento explicitamente ativado retoma após reinício do navegador se a sessão do site ainda estiver válida. Só a preferência booleana de monitorar é mantida em disco: o primeiro resultado após reinício é uma nova base silenciosa. Se a sessão expirou ou houve troca de conta durante o monitoramento, a extensão limpa os dados e pede nova conexão. Enquanto o navegador está totalmente encerrado ou o computador suspenso, não há execução nem alertas.

## Desenvolvimento e pacote

Revisão de 04/10/2026: menos gravações e chamadas de atualização do ícone, cancelamento de corpos HTTP rejeitados e recuperação após falhas de persistência. Veja [melhorias e evidências de desempenho](docs/DESEMPENHO.md). A suíte atual contém 85 testes, incluindo atualização de 10 segundos, cancelamento e recuperação por alarmes. Veja [o funcionamento do intervalo](docs/INTERVALO.md).

Não é necessário instalar dependências. Use Node.js 22 ou posterior; a validação desta entrega utilizou Node 24.19.0.

```powershell
node scripts/check.mjs
node --test tests/*.test.js
pwsh -NoProfile -File scripts/package.ps1
```

O empacotamento executa as verificações, gera o ZIP instalável, um ZIP com o código/testes/documentação e `dist/SHA256SUMS.txt`. O pacote instalável contém somente `extension/*`. Não inclui o backend baixado, evidências, simuladores ou testes.

```text
extension/         Manifest, popup, service worker, logo e módulos locais
tests/             Contratos e integrações com transportes/APIs sintéticos
scripts/           Verificação, empacotamento e prévia visual identificada
docs/              Diagnóstico, integração, segurança e validação
evidence/          Proveniência local da análise; fora do pacote instalável
backend-source/    Revisão original consultada; fora do pacote e do Git local
dist/              Pacotes gerados e checksums
```

`node scripts/preview.mjs` abre um servidor em `http://127.0.0.1:4173/` somente para verificar o layout. A página se identifica como **PRÉVIA VISUAL · sem dados de fila**. Seus controles não acessam produção e não comprovam funcionamento como extensão instalada.

Não altere a URL em `extension/config.js` para um domínio não verificado. A ativação de WSS exige alterações reais de backend, autenticação, CSP, permissões e integração ao worker; mudar a constante `REALTIME_VERIFIED` não ativa o componente.

## Se não conectar

Confirme o login no mesmo navegador/perfil e o acesso da extensão ao domínio autorizado. Políticas de cookies, políticas corporativas ou diferenças entre o backend publicado e o repositório podem impedir a sessão. A extensão não tenta contornar essas políticas, ler cookies nem pedir a senha. Nessa situação, a equipe do backend deverá disponibilizar a delegação autenticada descrita em [INTEGRACAO.md](docs/INTEGRACAO.md).

Permissões e armazenamento estão detalhados em [SEGURANCA.md](docs/SEGURANCA.md).
