# Página do FaderDeck

Esta pasta contém a landing estática do FaderDeck, publicada pela Vercel.

**Página:** <https://faderdeck.com.br/>

## Conteúdo

A página apresenta o produto, benefícios, fluxo de configuração, compatibilidade documentada para Windows/macOS, downloads, planos, perguntas frequentes e informações de rodapé. O Hero é identificado como ilustração. A seção de recursos inclui capturas do painel desktop e do controlador no celular.

A conexão por tethering USB é uma alternativa experimental: a interface é
identificada por nome ou faixa de IP, o que não comprova o transporte por cabo.
A comunicação entre o navegador do telefone e o computador depende do sistema,
das regras de rede e do firewall. Teste o QR e a resposta dos controles no
aparelho real antes de usar em palco; não há garantia de latência. A tela local
permite escolher Wi-Fi ou Cabo USB e lembra a última preferência neste
computador. No macOS, `en0` é tratado como rede local mesmo na faixa
`172.20.10.x`, enquanto outras interfaces nessa faixa são candidatas a USB.
O seletor USB aparece nos detalhes apenas quando há mais de uma candidata.
O pareamento nos dois modos usa o QR dinâmico da ponte local e seu token; o QR
do site oficial não estabelece a conexão com a ponte.

O guia `/guia/` explica o pareamento de iPhone e Android. As imagens do modal
em `public/images/guia/` usam endereços e códigos fictícios, não uma sessão
real. Para substituir os espaços reservados, salve capturas reais em
`public/images/guia/ios-acesso-pessoal.png` e
`public/images/guia/android-ancoragem-usb.png`; recomenda-se 600 × 1200 px,
mostrando respectivamente Acesso Pessoal e Ancoragem USB. Remova notificações,
nomes de dispositivos e outros dados pessoais antes de publicar.

O portal oferece checkout autenticado para os planos Solo (R$ 30,00) e Multi (R$ 50,00), além de consulta do status do pedido. Os novos links de pagamento são válidos por uma hora; após esse prazo, é necessário gerar outro link. A compra exige e-mail confirmado no Supabase Auth; o portal usa apenas a chave publishable. A licença só é ativada após consulta `payment_check` pelo servidor e execução da RPC transacional. O retorno do checkout fornece identificadores para reconciliação, mas nunca é usado como prova de pagamento. Se o webhook não chegar, o comprador deve usar **Continuar** na InfinitePay para retornar com os identificadores e depois verificar o pagamento no portal; somente o número do pedido não é suficiente para a consulta à InfinitePay.

O modal permite cadastro ou acesso à conta antes do pagamento e apresenta os [Termos de uso](termos.html), a [Política de privacidade](privacidade.html) e a [Política de reembolso](reembolso.html). O aceite no cadastro e no checkout é salvo em `user_metadata.legal_acceptance`, com versão e horário do dispositivo; o registro é substituível pelo usuário e não é prova imutável nem usa horário confiável do servidor. Uma licença ativa impede a compra do mesmo plano ou de um plano inferior; o upgrade de Solo para Multi cobra o valor integral do Multi e atualiza a licença existente após a confirmação, preservando os dispositivos.

Ao alterar os documentos sujeitos a aceite, atualize a versão `legalVersion` em `checkout.js` e mantenha uma cópia histórica dos documentos. A foto de terceiros do loopMIDI não é publicada no site; o guia aponta para sua fonte. As capturas do FaderDeck ainda exigem confirmação da titularidade e autorização dos eventuais elementos de terceiros nelas presentes.

## Arquivos

- `index.html`: conteúdo da landing e hrefs existentes de download.
- `styles.css`: estilo visual e responsividade; usa fontes instaladas no dispositivo.
- `app.js`: CTA inteligente, seleção de instalador e menu móvel acessível.
- `checkout.js`: autenticação do portal, criação de checkout pelo Supabase, retorno de pagamento e consulta do status por RLS.
- `platform-detection.js`: detecção de plataforma e arquitetura, preservada.
- `images/`: capturas do painel desktop e do controlador no celular.
- `guia-midi-windows.html` e `guia-midi-windows.css`: tutorial visual de Windows e folha de estilo.
- `guia/`: guia de conexão de celular por USB e Wi-Fi, com abas para iPhone e Android.
- `public/images/guia/`: exemplos do modal e espaços reservados para capturas dos celulares.
- `public/favicon.ico`: ícone da marca em 32 × 32 pixels para as abas do navegador.
- `public/faderdeck-icon.png`: ícone de marca usado como favicon e publicado em URL estável para compartilhamento.

## Downloads e compatibilidade

Os links atuais permanecem fixos em `1.0.18`: Windows 64-bit, macOS Universal e macOS Monterey para Intel. O Universal requer macOS Ventura 13 ou posterior. Monterey 12 tem opção somente para Mac Intel. O instalador Windows depende do loopMIDI instalado e ativo para disponibilizar a porta MIDI virtual. No Mac, o aplicativo cria a porta automaticamente. A ajuda documenta somente ChurchDAW e Kontakt; não há promessa de compatibilidade universal.

A seleção automática identifica Windows 64-bit e encaminha macOS/arquiteturas desconhecidas para a escolha manual, preservando os IDs utilizados pelos testes. Não alterar URLs individualmente: para atualizar a versão após confirmar os arquivos da release, execute `npm run update:site-download-version -- 1.2.0` com a tag numérica correspondente.
Durante a preparação de uma nova versão do app, os links e o badge permanecem na última release publicada até que os novos instaladores estejam disponíveis.

## Autenticação e configuração

Os callbacks de confirmação de e-mail e recuperação de senha usam o cliente
`@supabase/supabase-js`, empacotado pelo Vite. Configure `VITE_SUPABASE_URL` e
`VITE_SUPABASE_PUBLISHABLE_KEY` nas variáveis de ambiente de build do Vercel e
no `.env` local (veja `.env.example`). A chave publishable/anon é pública e fica
no bundle do navegador; nunca configure uma chave `secret` ou `service_role`
com o prefixo `VITE_`.

Configure `https://faderdeck.com.br/` como URL de redirecionamento permitida no
Supabase Auth. A allowlist CORS das Edge Functions inclui explicitamente
`https://faderdeck.com.br`, `https://www.faderdeck.com.br` e
`https://app.faderdeck.com.br`. O alias Vercel anterior permanece permitido
durante a transição; `localhost:5173` e `127.0.0.1:5173` são origens explícitas
de desenvolvimento. O segredo opcional `FADERDECK_WEB_URL` adiciona uma origem
HTTPS exata; nenhuma dessas respostas usa `Access-Control-Allow-Origin: *`.

Links de confirmação e demais OTPs de e-mail compartilham a expiração de
24 horas (`auth.email.otp_expiry` / `mailer_otp_exp` no Supabase Auth). Um
reenvio substitui o link anterior. No portal, links expirados oferecem reenvio
de confirmação; para recuperação de senha, solicite um novo código no app.

`INFINITEPAY_API_KEY` e `INFINITEPAY_HANDLE` são secrets somente das Edge
Functions Supabase. Configure-os pelo Supabase CLI (`supabase secrets set`);
não os adicione ao `.env` do site, às variáveis `VITE_`, ao renderer Electron ou
ao Git. O Vite injeta a versão de `package.json` no bundle do portal, enviada no
cabeçalho `x-app-version` ao iniciar o checkout; publique o site junto com cada
atualização de versão. Assim, um site antigo não consegue se apresentar como uma
versão mais nova suportada. Após o pagamento, escolha **Continuar** na
InfinitePay para retornar ao site com os dados da transação. O botão contextual
“Já paguei / Verificar agora” verifica o pedido com a InfinitePay; caso o
retorno não tenha os identificadores necessários, aguarde o webhook ou volte
pelo botão **Continuar**. O checkout abre em outra aba, e pedidos pendentes com
link criado são exibidos por até uma hora após a criação. No desktop, “Já paguei / Verificar pagamento”
revalida a licença e tenta reconciliar o último pedido pendente.

Após confirmar o pagamento e verificar a licença do plano, o portal encerra somente a sessão web local. O cadastro iniciado no checkout recebe o marcador `user_metadata.checkout_signup`; na confirmação, o portal também consulta o histórico de trial e pedidos e a data da licença para distinguir primeira compra de trial ou upgrade. Se não for possível verificar o histórico, informa a limitação e oferece orientação genérica. Contas anteriores a esse marcador recebem a orientação para voltar ao aplicativo, com um link opcional para reinstalação.

O teste gratuito começa na primeira validação do computador pelo servidor e
dura sete dias corridos. Uma conta nova em um computador já utilizado mantém o
prazo anterior, sem reiniciar o teste. Quando expira, a conta continua podendo
comprar uma licença; depois da confirmação, a licença substitui o trial.

O `vercel.json` constrói a página inicial e o guia do Windows a partir de `docs/` e publica `dist/`. No projeto
Vercel, use a raiz do repositório como diretório do projeto para aplicar essa
configuração.

## Cabeçalhos de segurança

O `vercel.json` aplica em todas as rotas `X-Content-Type-Options: nosniff`,
`X-Frame-Options: SAMEORIGIN`, `Referrer-Policy:
strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(),
geolocation=()` e `Cache-Control: no-store, no-cache, must-revalidate, private`.
O site não precisa de acesso à câmera, ao microfone ou à localização; a leitura
do QR pode continuar sendo feita pelo app de câmera do dispositivo. Por segurança,
nem os assets públicos são armazenados em cache; qualquer otimização futura
deve limitar cache público a arquivos com versão/hash, nunca ao HTML ou a dados
de conta. A ponte responde com `X-Frame-Options: DENY`, `nosniff` e a mesma
política de cache, inclusive em erros.

A CSP permite scripts e folhas de estilo apenas da própria origem, sem
`'unsafe-inline'` ou `'unsafe-eval'`. Os cinco estilos inline estáticos da
ilustração do palco foram movidos para `styles.css`, portanto não são necessários
hashes nem nonces. Imagens e fontes também podem usar `data:`. Conexões são
limitadas à própria origem e a `https://*.supabase.co` e `wss://*.supabase.co`,
para Auth e Edge Functions; objetos são proibidos, `base-uri` e formulários são
restritos à origem, e `frame-ancestors 'self'` impede incorporação por outros
sites. Antes do deploy, confirme que `VITE_SUPABASE_URL` corresponde a essa
allowlist. Para um domínio Supabase personalizado, acrescente explicitamente sua
origem HTTPS (e WSS, se necessária) à CSP. Um servidor estático diferente da
Vercel precisa configurar os mesmos cabeçalhos no próprio servidor; o Vite não
os aplica.

A Vercel serve arquivos estáticos e não define `Access-Control-Allow-Origin`
global: esses recursos não precisam de CORS para navegação normal. As operações
web cross-origin `create-checkout` e `account-delete` usam o helper CORS das Edge
Functions: ele remove qualquer valor preexistente e reflete a origem somente
quando corresponde à allowlist exata; respostas incluem `Vary: Origin` e não
expõem wildcard. As demais funções chamadas pelo aplicativo desktop não dependem
de CORS de navegador. CORS limita leitura no browser, mas não substitui a
autenticação Bearer validada no servidor.

O alerta Anti-CSRF do OWASP ZAP é um falso positivo para as rotas web atuais: a
Vercel não hospeda endpoints próprios de mutação, e as funções comerciais
(`create-checkout`, `account-delete`, `license-validate`, `trial-start`,
`trial-status` e `device-remove`) exigem um JWT no cabeçalho
`Authorization: Bearer ...`, validado pelo Supabase Auth. A sessão do portal é
enviada pelo SDK como Bearer; não há autenticação dessas mutações por cookie
ambiental. Um cookie isolado não autentica a requisição (há teste automatizado
para esse caso). O webhook da InfinitePay é a exceção intencional: é uma chamada
servidor-a-servidor sem sessão de usuário e confirma pagamento consultando o
provedor, não usando cookies do navegador.

Os formulários de conta usam o SDK e têm fallback POST, não GET. Links de
autenticação do Supabase ainda podem chegar com código ou `token_hash` na query
ou tokens no fragmento, conforme o fluxo configurado pelo provedor; o SDK precisa
desses dados para concluir o callback, após o qual o portal limpa a URL. Evite
registrar URLs de callback em logs e monitoração. Os identificadores retornados
pelo checkout não comprovam pagamento.

## Prévia local

```bash
npm run dev:site
```

Abra a URL local apresentada pelo Vite. Para validar o bundle de produção,
execute `npm run build:site`.
