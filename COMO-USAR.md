# Como usar a extensão Metre

## 1. Instalar

1. No [GitHub do projeto](https://github.com/GuilhermeAntony/metre-fila-extension), clique em **Code → Download ZIP**.
2. Extraia os arquivos em uma pasta permanente.
3. Abra `chrome://extensions` no Chrome ou `edge://extensions` no Edge.
4. Ative o **Modo do desenvolvedor** e clique em **Carregar sem compactação**.
5. Selecione a pasta **extension**, que contém o arquivo `manifest.json`.
6. Fixe o ícone do Metre na barra do navegador.

## 2. Conectar

1. Abra a extensão e clique no botão **Abrir o site**.
2. Faça login no Metre usando o mesmo navegador e perfil.
3. Volte à extensão e clique em **Conectar sessão do site**.
4. Confira sua posição fixa e seu status. A consulta também registra sua presença no Metre.

## 3. Usar no dia a dia

- **Ativar notificações e som:** clique no botão destacado, permita as notificações e ouça o teste. Isso ativa os avisos de chamada e falha de conexão.
- **Seus alertas:** habilite os avisos desejados e permita as notificações quando o navegador solicitar.
- **Rotação da fila:** confira quem tem a vez, quem é o próximo elegível e quem teve a vez anterior. Quando você for o próximo, o ícone mostra **PRÓX**. Ative **Quando eu for o próximo** em **Seus alertas** para também receber um aviso.
- **Atualizar:** consulte novamente, respeitando o intervalo mínimo e eventuais pausas do servidor.
- **Testar som:** abra **Seus alertas** e use este botão para conferir o volume.
- **Silenciar todos os alertas:** mantenha o acompanhamento sem receber avisos.
- **Sair da extensão:** encerre o acompanhamento. Para sair também da conta, faça logout no site.

Quando for sua vez, o painel mostra **É SUA VEZ DE ATENDER!** e o ícone mostra **VEZ**. Quando a conexão falhar, aparece uma faixa de atenção e um **!** vermelho no ícone. Os avisos ativados emitem um som próprio da extensão, mesmo com a aba do site e o painel fechados. A mesma falha temporária avisa uma vez; uma nova queda após reconexão pode avisar novamente. As notificações de chamada e conexão solicitam permanência até interação, conforme o suporte do sistema operacional.

A primeira sincronização não repete alertas antigos. A posição exibida é a posição fixa oficial, não a quantidade de pessoas à sua frente.

Você pode fechar o painel e a aba do site. A próxima consulta ocorre **10 segundos após a consulta bem-sucedida**, enquanto o processo da extensão estiver ativo. Suspensão pelo navegador pode aumentar esse intervalo; a recuperação usa alarmes de **30 segundos ou mais**. Com o navegador encerrado ou o computador suspenso, não há atualizações nem alertas.

## 4. Atualizar a extensão ou reconectar

- **Nova versão:** baixe novamente o projeto, substitua os arquivos na pasta usada na instalação e clique em **Recarregar** na página de extensões do navegador.
- **Sessão expirada ou troca de conta:** entre no site com a conta desejada e conecte novamente pela extensão.
- **Sem conexão:** confirme a internet e o login no mesmo perfil. A extensão tenta recuperar falhas temporárias automaticamente.

Não é necessário instalar Node.js nem compilar o projeto para usar a extensão. O funcionamento com contas reais ainda depende da homologação descrita em [TESTES.md](docs/TESTES.md).
