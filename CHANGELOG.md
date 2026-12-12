# Histórico de versões

Em cada versão, **Destaques para você** reúne as novidades exibidas no aplicativo.
**Correções & Arquitetura** registra detalhes técnicos para manutenção.

## 1.0.18

### Destaques para você

- Conecte o celular pelo modal simplificado, escolhendo Wi-Fi ou Cabo USB.
- Consulte o novo guia de conexão para iPhone e Android no site e no guia rápido.
- Use a seleção automática da saída MIDI e troque de porta diretamente no modal.
- Comece pelo cadastro no primeiro acesso e volte à tela de login ao sair da conta.

### Correções & Arquitetura

- Detecção experimental de ancoragem USB e separação das interfaces USB e de rede local.
- Proteção da interface durante a inicialização e o encerramento da sessão.
- Testes de pareamento, autenticação, atualização e navegação responsiva do guia.
- O guia usa imagens ilustrativas do modal e espaços reservados para capturas de iOS e Android.
- A conexão USB depende do aparelho e do sistema; teste com o dispositivo real antes de usar em palco.

## 1.0.17

### Destaques para você

- Abra o guia rápido no aplicativo e consulte a configuração ilustrada do REAPER.
- Consulte as instruções de MIDI para ChurchDAW, Kontakt e REAPER no site e no desktop.
- Cadastre ou redefina sua senha com pelo menos oito caracteres, letras e números.

### Correções & Arquitetura

- Atualização das orientações de privacidade e das regras de autenticação locais.
- Testes do guia no painel desktop, do checkout e das imagens distribuídas no aplicativo e no site.

## 1.0.16

### Destaques para você

- Reconecte o celular ao reabrir o FaderDeck sem precisar escanear o QR novamente.
- Receba uma instrução clara quando o código de pareamento for revogado.
- Conecte o celular com um QR em destaque e uma indicação discreta da saída MIDI.

### Correções & Arquitetura

- Persistência local do código de pareamento e encerramento da porta da ponte ao sair.
- Interrupção das tentativas de reconexão quando a sessão mobile é revogada.
- Testes de reinicialização, reconexão e interface de pareamento.

## 1.0.15

### Destaques para você

- Conecte o celular e configure a saída MIDI diretamente pelo indicador ou menu do aplicativo.
- No Windows, encontre automaticamente a porta loopMIDI ou siga o assistente para criá-la.
- Receba instruções claras para confirmar seu e-mail e reenviar links expirados.
- Use uma interface focada em faders no desktop e no celular.

### Correções & Arquitetura

- Seleção e persistência da saída MIDI no Windows, preservando a porta virtual nativa no macOS.
- Ajustes de autenticação e confirmação de e-mail, com testes de interface.
- Controles de pads ocultos, com compatibilidade preservada para layouts existentes.

## 1.0.14

### Destaques para você

- Gerencie a troca de computador do Plano Solo com confirmação e prazo de 90 dias.
- Substitua computadores do Plano Multi respeitando o intervalo de 30 dias por vaga.
- Faça upgrade do Plano Solo para o Multi e acompanhe a confirmação da licença.
- Consulte informações mais claras sobre os planos e o checkout.

### Correções & Arquitetura

- Transferência atômica de dispositivos e proteção dos limites no Supabase.
- Ajustes nas telas de acesso, checkout e recuperação de senha.
- Testes de licenciamento, confirmação de transferência e interface.

## 1.0.13

### Destaques para você

- Entre com sua licença ativa sem que avisos do teste gratuito bloqueiem o acesso.
- Continue usando o FaderDeck offline dentro do prazo da sua licença ou teste.
- Confira a versão instalada no painel e receba o aviso quando houver atualização.

### Correções & Arquitetura

- Restauração da sessão e do acesso offline protegido, respeitando o plano e os dispositivos.
- Reconciliação online de licenças e correção do fluxo de exibição de atualizações.
- Testes de inicialização, licença, acesso offline, MIDI e atualização.

## 1.0.12

### Destaques para você

- Seu período de teste mantém a data de vencimento ao acessar em outro computador.
- No Windows, o FaderDeck se fecha automaticamente ao abrir o instalador da atualização.

### Correções & Arquitetura

- Validação de trial por conta e computador, preservando a data mais restritiva.
- Testes para o prazo do trial e a abertura do instalador.
- Orientações de configuração do remetente de e-mails no Supabase Auth.

## 1.0.11

### Destaques para você

- Comece a usar o FaderDeck sem perguntas de migração na primeira abertura.
- Importe os dados da ponte antiga quando quiser pelo menu Configurações.
- Encontre uma dica prática para mapear faders na DAW, no aplicativo e no guia.

### Correções & Arquitetura

- Inicialização sem diálogo de migração ou QR automático em instalações novas.
- Orientações de importação e inicialização adaptadas a Windows e macOS.
- Atualização do cache e testes de inicialização, importação e guias responsivos.

## 1.0.10

### Destaques para você

- Baixe atualizações no próprio FaderDeck e acompanhe o progresso.
- Continue usando sua licença offline por mais tempo após a verificação online.
- Conte com uma sessão protegida e melhorias de segurança no acesso.

### Correções & Arquitetura

- Cofre de sessão criptografado e verificação de validade offline.
- Proteção das rotas locais, pareamento e tentativas de login.
- Políticas de acesso de licenças e testes reforçadas no Supabase.
- Seleção de instaladores por plataforma, verificação de integridade e testes de atualização.

## 1.0.9

### Destaques para você

- Tenha mais espaço para tocar os faders com o celular deitado.
- Use o celular ou tablet como uma superfície de controle simplificada.
- Encontre o guia de instalação diretamente no site.

### Correções & Arquitetura

- Ajuste da largura e do espaçamento dos faders no Modo Palco em celulares na horizontal, com rolagem para os demais canais.
- Interface remota simplificada, com edição e configurações restritas ao computador.
- Correção da publicação do guia de instalação e dos links internos do site.
- Atualização do cache do cliente e testes de regressão para navegação e controles.

## 1.0.8

### Destaques para você

- Organize seus faders com mais facilidade.
- Encontre seus faders na mesma ordem no Modo Palco.
- Toque no Modo Palco sem avisos cobrindo seus controles.

### Correções & Arquitetura

- Substituição do posicionamento livre por uma grade ordenada e persistente.
- Sincronização da ordem dos controles entre edição e Modo Palco.
- Correção da detecção da ponte e posicionamento do aviso de desconexão.
- Sincronização de faders e pads entre o computador, dispositivos pareados e retorno MIDI.
- Validação de pareamento WebSocket e de mensagens MIDI na ponte.
- Atualizações de rede local, testes de regressão e automação de release.

## 1.0.7

### Correções & Arquitetura

- Ajustes no licenciamento por dispositivo e no acesso offline.

## 1.0.6

### Correções & Arquitetura

- Implementação do licenciamento por dispositivo.

## 1.0.5

### Correções & Arquitetura

- Recuperação de senha por código no aplicativo desktop.
- Integração de autenticação, planos comerciais e esquema Supabase.
- Atualizações da página de apresentação e do guia MIDI para Windows.

## 1.0.4

### Correções & Arquitetura

- Ajuste do botão de saída do Modo Palco.
- Seleção de downloads compatíveis com a arquitetura do computador.

## 1.0.3

### Correções & Arquitetura

- Melhorias no Modo Palco e na prévia do site.
- Modularização da ponte e ampliação dos testes MIDI.
- Inclusão de verificações de ESLint e Prettier.

## 1.0.2

### Correções & Arquitetura

- Unificação dos instaladores de Windows e macOS e ajustes de empacotamento.
- Automação da publicação e atualização dos links de download.

## 1.0.1

### Correções & Arquitetura

- Versão histórica mencionada nos links de download; detalhes da release não estão disponíveis no histórico local.
