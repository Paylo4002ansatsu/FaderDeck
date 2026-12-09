# Edge Functions

As funções comerciais iniciais usam a identidade confirmada por
`auth.getUser()` e nunca aceitam identificadores de cliente enviados pelo
chamador. O cliente privilegiado é criado somente após a autenticação; configure
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` (ou `SUPABASE_ANON_KEY`) e
`SUPABASE_SECRET_KEY` (ou `SUPABASE_SERVICE_ROLE_KEY`) no ambiente das funções.
A chave privilegiada deve permanecer exclusivamente no servidor.

- `trial-start` (POST): recebe `device_hash` e opcionalmente `device_label` e
  usa a mesma validação de licenciamento para iniciar ou consultar o trial.
  O prazo pertence à conta e é compartilhado entre computadores; em uma máquina
  já registrada prevalece a data mais antiga entre conta e computador.
  Clientes antigos que não enviam o identificador recebem uma resposta
  de ativação pendente; o trial é criado apenas na validação do computador.
- `trial-status`: devolve o trial do cliente autenticado e marca como expirado
  quando o relógio do servidor alcança `ends_at`.
- `license-validate` (POST): valida a licença ou o teste do cliente e registra o
  dispositivo. A migration aplica o limite de cada plano de forma atômica e
  impede que uma conta ou computador reinicie o teste. A resposta inclui o
  plano, dispositivos, horário do servidor e, quando permitido, uma
  janela de validação offline de até 24 horas para o teste e 15 dias para
  licenças nos clientes novos. O cliente também respeita a expiração da licença
  ou do teste. O desktop guarda a sessão e a última
  validação no armazenamento protegido do sistema, quando disponível, para
  permitir uso offline após reiniciar quando a opção de manter a sessão está
  marcada. O bridge independente não oferece persistência offline após
  reiniciar. Clientes antigos continuam recebendo as janelas anteriores de 24
  ou 72 horas. Publique a Edge Function atualizada antes do novo desktop; uma
  função antiga pode limitar o novo cliente a 24 horas.
- `device-remove` (POST): mantida para clientes antigos, mas não libera mais
  vagas. A substituição é atômica em `license-validate`, com `replace_machine_id`
  e `confirm_transfer: true`, sempre para o computador da requisição. O Solo
  permite uma troca a cada 90 dias; no Multi cada slot pode ser trocado a cada
  30 dias. A primeira troca de cada slot está disponível imediatamente. O banco
  serializa as operações por cliente e informa `transfer_available_at` por slot.
  Cooldowns começam a ser registrados após esta migration: o histórico anterior
  não permite reconstruir com segurança todas as transferências. Um Solo sem
  dispositivo ativo, mas com histórico de remoção, recupera seu último vínculo.
- `account-delete` (POST): exige JWT Supabase válido e deriva o usuário
  exclusivamente de `auth.getUser()`. A função usa `service_role` apenas no
  servidor, anonimiza o cadastro e os vínculos não fiscais em uma transação,
  cancela checkouts pendentes, preserva dados comerciais anonimizados e remove
  a conta pelo Auth Admin API. Não envie `user_id` no corpo da requisição.
- `create-checkout` (POST): exige JWT válido, e-mail confirmado e `x-app-version` dentro da versão
  mínima suportada. Aceita somente `solo` ou `multi`, grava um pedido pendente e
  cria um link de pagamento único, válido por uma hora, com valores fixos em centavos e Pix
  e cartão habilitados. Os pagamentos são recebidos na conta InfinitePay associada à API Key;
  não se informa uma chave Pix no payload. O handle e a chave da InfinitePay são lidos
  exclusivamente dos secrets das Edge Functions.
  A ação `reconcile` exige a mesma autenticação e consulta somente pedidos da
  conta. Ela usa o `transaction_nsu` e o `slug` retornados pelo checkout para
  verificar o pagamento antes de liberar a licença. Sem esses identificadores,
  peça ao comprador que retorne pelo botão Continuar da InfinitePay.
- `infinitepay-webhook` (POST): endpoint público da InfinitePay; publique-o com
  `--no-verify-jwt`. A notificação não é assinada e nunca é prova de pagamento:
  a função consulta `/payment_check`, exige `success = true`, `paid = true` e
  compara `amount` (valor original em centavos) com o pedido. O checkout solicita
  o evento `paid` no objeto `webhook`, conforme a documentação da InfinitePay.
  `paid_amount` pode
  incluir taxas de parcelamento e não é usado para a comparação. A RPC
  `fulfill_infinitepay_payment` atualiza pedido, ordem comercial, licença e
  trials em uma única transação, com idempotência por `order_nsu`.

Configure `INFINITEPAY_API_KEY` e `INFINITEPAY_HANDLE` via
`supabase secrets set`; mantenha-os fora do Git, do bundle web e do aplicativo
desktop. Os testes automatizados substituem `fetch` e não criam links reais.

O desktop revalida o acesso a cada 30 segundos quando possível. A transferência
revoga o vínculo no servidor imediatamente, mas um computador desconectado pode
continuar usando o acesso offline previamente concedido por até 15 dias (ou até
a expiração da licença); ao reconectar, a revogação depende da próxima
revalidação. A proteção
offline depende do relógio local após reiniciar; ela rejeita um relógio anterior
à última validação, mas não impede toda manipulação de relógio ou do cliente.
Em headless/CI, quando a criptografia não estiver disponível, a sessão e a janela
offline ficam apenas em memória. Em produção, a indisponibilidade do cofre
seguro impede sua inicialização.

A migration `20261127000000_device_licensing.sql` foi aplicada ao projeto
remoto antes do deploy das funções. Ela preserva planos e dispositivos já
existentes; em bancos que ainda não possuem plano, classifica licenças antigas
como Multi (dois computadores). O backend comercial deve informar `plan_code` e
`max_devices` explicitamente ao criar novas licenças. A escrita direta das
tabelas de dispositivos e trials fica reservada ao backend. Trials antigos
são vinculados aos computadores que os utilizarem, sem reiniciar seus prazos.
Não é possível recuperar associações de computadores antigos que não foram
registradas; o prazo já salvo em `trials` continua sendo a referência da conta.
Antes de publicar as funções atualizadas, aplique e teste a migration local
`20261128000000_explicit_device_reactivation.sql` no ambiente apropriado.

O identificador do dispositivo é um hash do identificador do sistema operacional.
Quando este não está disponível, usa-se o endereço MAC ou o nome do computador
como alternativa; alterações nesses dados podem gerar outro identificador.
Identificadores enviados pelo cliente não impedem falsificação.

As funções devem ser testadas localmente antes de novas publicações. O fluxo de
checkout usa a API de produção da InfinitePay, que não oferece sandbox; não
invoque a criação real de links em testes automatizados.
