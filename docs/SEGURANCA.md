# Segurança, permissões e privacidade

## Permissões do pacote

| Permissão | Finalidade |
| --- | --- |
| `storage` | Preferências e estado mínimo do monitor |
| `alarms` | Consultas periódicas e recuperação sem popup |
| `offscreen` | Reprodução do arquivo de som local em documento oculto; nenhuma consulta ou manutenção artificial da sessão |
| `notifications` opcional | Solicitada somente ao habilitar alertas |
| Host exato do Metre | Consultar a API HTTPS oficial e invalidar dados ao chegar ao login |

Não usa `cookies`, `identity`, `tabs`, `activeTab`, `scripting`, `webRequest`, `<all_urls>` ou origens adicionais. `tabs.create` abre a URL fixa sem precisar da permissão ampla `tabs`. Permissões de host são por origem; o código também fixa a rota de leitura e rejeita redirecionamentos. [Requisições em extensões](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests).

A CSP permite código/estilos/imagens locais e conexão HTTPS apenas ao site. Não há avaliação dinâmica, CDN executável, conteúdo remoto executável, endpoints configuráveis por mensagens da página ou código gerado pelo servidor.

## Autenticação

O usuário entra no site pelo fluxo existente. O navegador envia o cookie conforme suas políticas, sem que o JavaScript da extensão leia seu valor. Não há cópia de senha, cookie, chave administrativa ou token no pacote ou armazenamento. Não é necessário alterar `HttpOnly`, `Secure` ou `SameSite`.

GET da fila chama `requireSession` no servidor. Falhas 401/403 encerram o monitoramento e limpam os dados. Em caso de política que impeça envio do cookie, a alternativa é uma delegação explícita de curta duração no backend; não contornar configurações do navegador. A proposta está em [INTEGRACAO.md](INTEGRACAO.md).

## Armazenamento

- `chrome.storage.session`, restrito a `TRUSTED_CONTEXTS`: ID da conta, snapshot mínimo próprio, versão, últimas 128 chaves de alerta, horários e estado de recuperação. Sobrevive à suspensão do worker, não ao reinício completo do navegador.
- `chrome.storage.local`, também restrito: quatro preferências booleanas de alertas e o booleano `monitoringEnabled`. Não guarda identidade, posição, histórico, senha ou token.
- Não usa `storage.sync`, armazenamento da página, cookies da extensão, telemetria, analytics ou logs com resposta bruta.

O booleano de monitoramento permite retomar após reinício. A retomada consulta a sessão atual e cria base silenciosa, sem restaurar dados de uma conta anterior do disco. [Storage Chrome](https://developer.chrome.com/docs/extensions/reference/api/storage).

## Isolamento e limpeza

`viewer.id` vincula o monitor à conta autenticada, mesmo se duas contas apontarem para o mesmo agente. Uma resposta de outra conta não é aplicada: encerra, limpa e exige nova conexão. Solicitações em andamento são abortadas e cada callback carrega uma geração de sessão, impedindo que uma resposta antiga volte após sair.

Ao sair ou expirar: snapshot, identidade e deduplicação são zerados; notificações anteriores são removidas; em expiração, o badge exibe apenas **!**, sem posição, e um novo aviso genérico pode ser emitido se habilitado; em saída voluntária o badge é removido; alarmes são cancelados; preferência de monitorar fica desativada. O cookie da sessão do site não é tocado. Preferências de alertas não pessoais são mantidas.

O content script roda somente em `/login*`, verifica o caminho exato `/login` ou `/login/` e envia um sinal de invalidação, sem ler formulário, DOM, senha, cookie ou armazenamento. O worker aceita esse sinal somente do frame superior da origem exata e da própria extensão. Outras ações só são aceitas da URL exata do popup. Não existe `onMessageExternal` nem `externally_connectable`.

Os números não são apresentados como atuais enquanto uma sessão restaurada/reaberta está sendo revalidada. Fora do canal contínuo, uma mudança de conta que não navegue ao login só poderá ser detectada na próxima consulta. Por isso a homologação entre contas reais e os mecanismos de revogação no servidor continuam necessários.

## Alertas

A chamada só é avisada quando o backend autoriza `shouldAlert`. A chave é consumida antes da notificação para evitar repetição após reinício do worker; uma queda nesse intervalo pode perder o aviso, em vez de repeti-lo. Alertas silenciados também são consumidos. O sistema operacional pode suprimir notificações por modo foco, política ou permissão.

Deduplicação vale para esta extensão neste perfil. O site usa seu próprio `localStorage`/`BroadcastChannel`; a extensão não lê nem altera esses registros. Se alertas do site e da extensão estiverem habilitados simultaneamente, pode haver um aviso em cada canal. Deduplicação entre canais precisa de um contrato de entrega no backend. Reconhecer uma chamada é uma ação operacional separada e não é feito automaticamente.
