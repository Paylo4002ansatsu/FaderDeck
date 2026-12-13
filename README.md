<p align="center">
  <img src="docs/logo.svg" alt="FaderDeck" width="72">
</p>

# FaderDeck

![Versão 1.0.18](https://img.shields.io/badge/vers%C3%A3o-1.0.18-20b2aa)
![macOS Universal](https://img.shields.io/badge/macOS-Universal%20%7C%20Apple%20Silicon-555)
![Windows x64](https://img.shields.io/badge/Windows-x64-555)
![Licença não informada](https://img.shields.io/badge/licen%C3%A7a-n%C3%A3o%20informada-555)

Transforme seu celular ou tablet em um controlador MIDI tátil por Wi-Fi local, com baixa latência. Controle sua música em softwares como Kontakt e ChurchDAW; MainStage e REAPER também podem receber MIDI, mas sua compatibilidade com o FaderDeck ainda não está documentada.

**[Baixar o FaderDeck](https://github.com/Paylo4002ansatsu/FaderDeck/releases)** · **[Site oficial](https://faderdeck.com.br/)** · **[Novidades](CHANGELOG.md)**

## Recursos

- **MIDI por Wi-Fi local:** conecte pelo QR Code usando HTTP e WebSocket, sem precisar de internet para a comunicação entre os dispositivos.
- **Sincronia em tempo real:** mova faders no celular ou no computador; o retorno da DAW depende da configuração de entrada MIDI.
- **Edição e Palco:** organize os faders em uma grade sem sobreposição, personalize cores e controles MIDI e mantenha a mesma ordem no palco.
- **Porta MIDI:** criada automaticamente no macOS; no Windows, conecte o FaderDeck a uma porta criada no loopMIDI.
- **Teste e licença:** 7 dias de avaliação por máquina, acesso com e-mail e senha e recuperação de senha por código enviado por e-mail.

## Instalação e MIDI

Baixe o instalador na página de [Releases](https://github.com/Paylo4002ansatsu/FaderDeck/releases). O aplicativo instalado não exige Node.js.

| Sistema | Requisitos | Configuração MIDI |
| --- | --- | --- |
| **macOS** | Universal: macOS 13+ (Intel e Apple Silicon). Monterey 12: instalador separado para Intel. | A porta virtual **FaderDeck** é criada automaticamente. |
| **Windows** | Windows 64-bit; [loopMIDI](https://www.tobias-erichsen.de/software/loopmidi.html) instalado e em execução. | Crie a porta **FaderDeck** no loopMIDI e selecione-a como saída MIDI no FaderDeck. |

No macOS, permita o acesso à rede local quando solicitado. O app não é assinado/notarizado e pode exigir autorização em **Privacidade e Segurança**. No Windows, o fornecedor do loopMIDI não confirma compatibilidade com Windows 11; consulte seus requisitos atuais.

Para importar um painel e código de pareamento de uma ponte antiga, abra o menu do ícone do FaderDeck e escolha **Configurações → Importar dados da ponte antiga**. Selecione a pasta que contém `faderdeck-layout.json` e/ou `.faderdeck-token`; os arquivos atuais são preservados com a extensão `.bak` antes da importação.

## Conecte e toque

1. Abra o FaderDeck, entre na sua conta e configure a porta MIDI conforme seu sistema.
2. Conecte computador e celular ou tablet à mesma rede Wi-Fi, sem isolamento entre dispositivos.
3. Clique em **Conectar celular**, leia o QR Code e abra o endereço no navegador.
4. Habilite a entrada **FaderDeck** na DAW e associe os controles usando MIDI Learn.

**Dica para MIDI Learn:** antes de ativar o mapeamento, experimente subir o fader da DAW para 15% a 30% do curso e, depois, percorra todo o fader no FaderDeck. [Veja os quatro passos e orientações](https://faderdeck.com.br/guia-midi-windows.html#dica-midi-learn).

Para espelhar mudanças da DAW, configure também a entrada MIDI no FaderDeck e o envio de retorno na DAW. Veja o [guia visual para Windows](https://faderdeck.com.br/guia-midi-windows.html) para ChurchDAW e Kontakt.

No celular ou tablet, use a Grade ou o Palco para tocar faders. A edição e as configurações ficam no computador; a opção de tela cheia depende do suporte do navegador.

Os pads estão temporariamente ocultos na interface. Layouts e presets existentes
com pads continuam compatíveis e preservam esses controles ao salvar ou exportar.

> **Rede e acesso:** use uma rede confiável: HTTP/WS não é criptografado, portanto não compartilhe o QR nem exponha a ponte à internet. A autenticação inicial requer internet. Após validação online, o acesso offline dura até 24 horas no teste e 7 dias na licença, respeitando a expiração do acesso.

O código de pareamento permanece o mesmo ao reiniciar o aplicativo. Ao gerar um novo código na administração, os celulares anteriores precisam escanear o novo QR.

Após o primeiro QR, o controlador guarda uma credencial por dispositivo e tenta os endereços
locais conhecidos automaticamente. Em **Conectar celular → Dispositivos pareados**, é possível
revogar um dispositivo; gerar um novo código revoga todos. O bridge é autenticado antes de cada
tentativa em outro endereço, mas a conexão HTTP/WS continua sem criptografia.

A reconexão automática só alcança endereços já conhecidos ou descobertos antes da troca de rede.
Use **Parear** para informar outro IP do mesmo computador. Armazenamento e instalação são
separados por origem e, no iOS, também podem ser separados entre Safari e Tela de Início. Em HTTP
por IP local, navegadores podem não oferecer instalação ou cache offline: se a origem inicial não
abrir, será necessário acessar o QR novamente. O endereço `localhost` no Android requer ADB reverse.

## Desenvolvimento

Requer Node.js 22 ou superior:

```bash
npm install
npm start
npm run check
```

Para a recuperação de senha, configure o template de e-mail do Supabase para incluir `{{ .Token }}`. As notas do modal de atualização ficam em `### Destaques para você` no [CHANGELOG.md](CHANGELOG.md). O aplicativo baixa o instalador oficial e o abre: no macOS, arraste o FaderDeck para Aplicativos e substitua a versão anterior; no Windows, siga o instalador.

No macOS, o FaderDeck usa automaticamente a porta virtual ou restaura a última saída MIDI escolhida, se disponível. No Windows, ele restaura a saída salva ou procura uma porta FaderDeck/loopMIDI. No modal de conexão, trocar a saída aplica e salva a escolha imediatamente.

No desktop, `assets/qr-overlay.html` reúne os modelos fixos dos modais de conexão e conta, `assets/qr-overlay.css` define sua aparência e `assets/qr-overlay.js` controla seus estados e eventos. O processo principal carrega os três arquivos no painel local; elementos dependentes do estado da conta continuam sendo criados pelo JavaScript.

Ao abrir o painel desktop, o FaderDeck verifica as releases publicadas e avisa quando há uma versão mais recente. A versão instalada aparece discretamente junto ao indicador de conta. Avisos de conta ou licença podem aparecer primeiro; o aviso opcional volta a aparecer na próxima abertura se a atualização não for instalada.

## Segurança de versão mínima e publicação

As Edge Functions comerciais (`trial-start`, `trial-status`, `license-validate` e `device-remove`) exigem `x-app-version` e JWT Supabase válido. A migration `20261129000000_minimum_supported_app_version.sql` cria `public.app_config`; sua leitura é pública e somente `service_role` pode escrever. A política bloqueia builds abaixo de `min_supported_version` com HTTP 426 (`APP_OUTDATED`). O cliente Electron envia a versão retornada por `app.getVersion()` e habilita MIDI, WebSocket e acesso LAN após validação online ou dentro da janela offline armazenada com segurança para a conta e o computador. Uma rejeição explícita do servidor invalida o acesso armazenado.

### Implantação da licença assinada

Antes de publicar o novo executável, configure o segredo `FADERDECK_ENTITLEMENT_PRIVATE_KEY`
no projeto Supabase e implante a função `license-validate`. A versão nova exige respostas
assinadas; publicá-la antes da função impede a validação online. Os clientes anteriores continuam
recebendo o formato antigo. Caches antigos com integridade local válida continuam funcionando
por até sete dias; caches sem integridade verificável exigem revalidação online.

Com o projeto Supabase correto vinculado e o arquivo privado local preparado, execute:

```bash
npx supabase secrets set --env-file .faderdeck-secrets/supabase.env
npx supabase functions deploy license-validate
```

O arquivo privado é ignorado pelo Git; mantenha cópia segura fora do repositório, não o inclua em
artefatos nem o compartilhe em mensagens. A chave pública correspondente está no verificador
do aplicativo. A substituição da chave exige coordenar a nova chave pública e a implantação do
servidor antes da release. Teste o upgrade e uma conta válida antes da publicação.

### Checklist para elevar `min_supported_version`

1. Publique e valide a nova versão do instalador e a release do GitHub antes de alterar o mínimo. Atualize `latest_version` e, após confirmar o download em cada plataforma suportada, eleve `min_supported_version` em `public.app_config` usando credenciais `service_role` somente em ambiente administrativo seguro.
2. Confirme que a release mais recente contém instaladores assinados/publicados e que o link de download abre. Builds abaixo do mínimo serão bloqueados; mantenha janela e aviso de atualização compatíveis com a comunicação aos usuários.
3. Ao elevar o mínimo, arquive releases incompatíveis na página **GitHub → Releases** (marque-as como *pre-release* ou exclua-as, conforme a política de retenção), e remova ou corrija links públicos antigos de download no site e na documentação. Preserve fontes e artefatos exigidos por auditoria/rollback em armazenamento privado; não apague tags sem avaliar referências e reprodutibilidade.
4. Verifique no painel Supabase os valores de `min_supported_version` e `latest_version`, faça teste de versão ausente/antiga (426), teste de JWT ausente/inválido (401) e smoke test em conta válida antes de anunciar o corte.
5. Audite `.github/workflows/`, `package.json`, `.env*`, `runtime-config.generated.cjs` e o conteúdo do instalador. Chaves `service_role`, tokens pessoais, credenciais de assinatura e segredos de publicação devem existir apenas como GitHub Actions Secrets/variáveis protegidas e nunca no repositório, log, artefato ou bundle. `SUPABASE_URL` e chave publishable/anon são públicas por desenho; não as confunda com `service_role`.

Execute `npm run check`, `npm run test:db`, `npx supabase db push` e `npx supabase functions deploy` para validar e publicar. Deploy exige CLI autenticada e projeto Supabase vinculado.
