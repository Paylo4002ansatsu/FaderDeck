// Injetado pelo app desktop dentro do painel: botão "Conectar celular" + janela com o QR.
(() => {
  if (window.__fdQrInstalled) return;
  if (typeof window.__fdQrTemplates !== 'string')
    throw new Error('Os modelos do painel de conexão não foram carregados.');
  const templates = document.createElement('template');
  templates.innerHTML = window.__fdQrTemplates;
  delete window.__fdQrTemplates;
  function cloneTemplate(id) {
    const template = templates.content.querySelector(`#${id}`);
    if (!template?.content.firstElementChild) throw new Error(`Modelo ausente: ${id}`);
    return template.content.firstElementChild.cloneNode(true);
  }
  window.__fdQrInstalled = true;

  let modal = null;
  let opening = false;
  let accountStatusPromise = null;
  let accountStatusPending = false;
  let accountStatusGeneration = 0;
  let midiPollTimer = null;
  let pairingPollTimer = null;
  let authRequired = true;
  let logoutPending = false;
  let logoutBlocked = false;
  const PAIRING_MODE_KEY = 'faderdeck.pairing-mode';

  function publishAccountStatus(status) {
    authRequired = status?.session?.authenticated !== true;
    document.body.classList.toggle('fdqr-auth-required', authRequired);
    renderAccountIndicator(status);
    if (status?.app_outdated === true) {
      close();
      window.dispatchEvent(new CustomEvent('faderdeck:account-status', { detail: status }));
      if (
        authRequired &&
        !logoutPending &&
        (!modal?.querySelector('.fdqr-access') || modal.dataset.authenticated === 'true')
      ) {
        showAccess(
          status,
          status
            ? ''
            : 'Não foi possível consultar a conta. Verifique a conexão e tente novamente.',
          { mode: status && !status.has_logged_in_before ? 'signup' : 'login' },
        );
        return;
      }
      return;
    }
    window.dispatchEvent(new CustomEvent('faderdeck:account-status', { detail: status }));
    if (status?.entitlement?.allowed !== true && modal) {
      if (!modal.querySelector('.fdqr-access')) close();
      else if (modal.dataset.accessAllowed === 'true') showAccess(status);
    }
  }

  function close() {
    if (midiPollTimer !== null) clearTimeout(midiPollTimer);
    midiPollTimer = null;
    if (pairingPollTimer !== null) clearTimeout(pairingPollTimer);
    pairingPollTimer = null;
    document.removeEventListener('keydown', onKey, true);
    if (modal) {
      modal.remove();
      modal = null;
    }
  }
  function onKey(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      if (!authRequired) close();
    }
  }

  async function requestJson(url, options = {}) {
    const response = await window.faderDeckApiFetch(url, { cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.error || `Falha HTTP ${response.status}`);
      error.code = data.code;
      throw error;
    }
    return data;
  }

  function translateAccountError(message, isReset) {
    if (!isReset) return message;
    if (/rate limit|for security purposes/i.test(message)) {
      return 'Aguarde 60 segundos antes de solicitar um novo código de recuperação.';
    }
    if (/error sending recovery email/i.test(message)) {
      return 'Não foi possível enviar o e-mail de recuperação. Tente novamente mais tarde.';
    }
    if (/invalid email|email address.*invalid/i.test(message)) {
      return 'O endereço de e-mail informado é inválido.';
    }
    return message;
  }

  function accountStatusText(status) {
    if (!status?.session?.authenticated) return 'Não autenticado';
    const entitlement = status.entitlement || {};
    if (entitlement.allowed === true && entitlement.kind === 'license') {
      return entitlement.plan_code === 'solo_30'
        ? 'Plano Individual — R$ 30 (1 dispositivo)'
        : entitlement.plan_code === 'multi_50'
          ? 'Plano Multi — R$ 50'
          : 'Licença ativa';
    }
    if (entitlement.allowed === true && entitlement.kind === 'trial') {
      const remaining = Date.parse(entitlement.expires_at) - Date.parse(entitlement.server_time);
      const days = Number.isFinite(remaining) ? Math.max(1, Math.ceil(remaining / 86400000)) : null;
      return days
        ? `Teste Grátis · ${days} ${days === 1 ? 'dia restante' : 'dias restantes'}`
        : 'Teste Grátis';
    }
    if (status.app_outdated || entitlement.code === 'APP_OUTDATED') return 'Atualização necessária';
    if (entitlement.reason) return 'Verificação indisponível';
    return status.trial_expired || entitlement.code === 'LICENSE_EXPIRED'
      ? 'Expirado'
      : 'Acesso indisponível';
  }

  function renderAccountIndicator(status) {
    let indicator = document.getElementById('fd-account-status');
    if (!indicator) {
      indicator = document.createElement('div');
      indicator.id = 'fd-account-status';
      indicator.setAttribute('role', 'status');
      document.body.appendChild(indicator);
    }
    indicator.replaceChildren();
    const label = document.createElement('span');
    label.textContent = accountStatusText(status);
    indicator.appendChild(label);

    if (typeof window.__fdDesktopVersion === 'string' && window.__fdDesktopVersion) {
      const version = document.createElement('span');
      version.className = 'fd-app-version';
      version.textContent = `v${window.__fdDesktopVersion}`;
      version.setAttribute('aria-label', `Versão do FaderDeck ${window.__fdDesktopVersion}`);
      indicator.appendChild(version);
    }

    if (status?.session?.authenticated) {
      const logout = document.createElement('button');
      logout.type = 'button';
      logout.textContent = 'Sair';
      logout.addEventListener('click', logoutAccount);
      indicator.appendChild(logout);
      const manage = document.createElement('button');
      manage.type = 'button';
      manage.textContent = 'Conta';
      manage.addEventListener('click', () => showAccess(status));
      indicator.appendChild(manage);
    } else {
      const signIn = document.createElement('button');
      signIn.type = 'button';
      signIn.textContent = 'Entrar';
      signIn.addEventListener('click', () =>
        showAccess(
          status,
          status
            ? ''
            : 'Não foi possível consultar a conta. Verifique a conexão e tente novamente.',
        ),
      );
      indicator.appendChild(signIn);
    }
  }

  async function logoutAccount() {
    if (logoutPending) return;
    logoutPending = true;
    logoutBlocked = true;
    if (guideDialog?.open) guideDialog.close();
    for (const backdrop of document.querySelectorAll('#root .modal-backdrop')) {
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    }
    const signedOut = { session: { authenticated: false }, entitlement: { allowed: false } };
    setAccountStatus(signedOut);
    showAccess(signedOut, 'Encerrando sessão…', { pending: true });
    try {
      const nextStatus = await requestJson('/api/account/logout', { method: 'POST' });
      if (nextStatus?.session?.authenticated !== false)
        throw new Error('Não foi possível confirmar o encerramento da sessão.');
      setAccountStatus(nextStatus);
      logoutBlocked = false;
      showAccess(nextStatus);
    } catch (error) {
      showAccess(signedOut, `Não foi possível encerrar a sessão: ${error.message}`, {
        pending: true,
        retryLogout: true,
      });
    } finally {
      logoutPending = false;
    }
  }

  function showAccess(
    status,
    errorMessage = '',
    { mode = 'login', pending = false, retryLogout = false } = {},
  ) {
    if (modal) close();
    authRequired = status?.session?.authenticated !== true;
    document.body.classList.toggle('fdqr-auth-required', authRequired);
    modal = cloneTemplate('fdqr-access-template');
    modal.dataset.accessAllowed = String(status?.entitlement?.allowed === true);
    modal.dataset.authenticated = String(status?.session?.authenticated === true);
    const card = modal.querySelector('.fdqr-access');
    const closeButton = card.querySelector('.fdqr-x');
    closeButton.hidden = authRequired;
    closeButton.addEventListener('click', close);
    const accountPanel = card.querySelector('.fdqr-account-panel');
    const title = card.querySelector('#fdqr-access-title');
    const accountMessage = card.querySelector('.fdqr-account-heading .fdqr-sub');
    const authenticated = status?.session?.authenticated === true;
    const trialExpired =
      authenticated &&
      status.trial_expired === true &&
      status.entitlement?.allowed !== true &&
      status.entitlement?.kind !== 'license' &&
      !status.entitlement?.reason &&
      !status.app_outdated;
    title.textContent = authenticated
      ? trialExpired
        ? 'Período de Avaliação Encerrado'
        : 'Sua conta FaderDeck'
      : '';
    accountMessage.textContent = authenticated ? `Conta: ${status.session.email || ''}` : '';
    const message = card.querySelector('.fdqr-access-message');
    message.classList.toggle(
      'fdqr-access-error',
      Boolean(errorMessage) && (!pending || retryLogout),
    );
    message.textContent =
      errorMessage ||
      status?.entitlement?.message ||
      (status?.app_outdated
        ? 'Esta versão do FaderDeck foi descontinuada. Atualize para continuar.'
        : status?.supabase_configured === false
          ? 'A autenticação ainda não está configurada neste ambiente.'
          : status?.entitlement?.allowed === true && status.entitlement.kind === 'trial'
            ? `Teste de 7 dias ativo. Término: ${status.entitlement.expires_at || 'consulte sua conta'}.`
            : status?.entitlement?.allowed === true
              ? 'Sua licença está ativa.'
              : status?.session?.authenticated
                ? status.trial_available
                  ? 'Sua conta pode iniciar o teste grátis de 7 dias.'
                  : trialExpired
                    ? 'Seu acesso expirou. Adquira uma licença para continuar.'
                    : 'Não foi possível confirmar seu acesso. Atualize sua licença e tente novamente.'
                : '');
    message.hidden = !message.textContent;

    if (authenticated && status?.entitlement?.code === 'DEVICE_REACTIVATION_REQUIRED') {
      const reactivate = document.createElement('button');
      reactivate.type = 'button';
      reactivate.className = 'fdqr-act';
      reactivate.textContent = 'Reativar este computador';
      reactivate.addEventListener('click', async () => {
        reactivate.disabled = true;
        try {
          const nextStatus = await requestJson('/api/account/devices/activate', { method: 'POST' });
          setAccountStatus(nextStatus);
          showAccess(nextStatus);
        } catch (error) {
          message.textContent = error.message;
          message.hidden = false;
          reactivate.disabled = false;
        }
      });
      accountPanel.appendChild(reactivate);
    }

    let deviceActions = null;
    if (authenticated && status?.entitlement?.code === 'DEVICE_LIMIT_REACHED') {
      const devices = document.createElement('div');
      const solo = status.entitlement.plan_code === 'solo_30';
      for (const device of status.entitlement.devices || []) {
        const row = document.createElement('div');
        const name = document.createElement('span');
        name.textContent = device.name || 'Computador';
        row.appendChild(name);
        const available = device.transfer_available_at;
        const blocked =
          available && Date.parse(available) > Date.parse(status.entitlement.server_time);
        if (blocked) {
          const notice = document.createElement('p');
          const date = new Intl.DateTimeFormat('pt-BR', {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(available));
          notice.textContent = solo
            ? `Transferência de dispositivo já utilizada. Próxima troca disponível em ${date} ou faça upgrade para o Plano Multi.`
            : `Próxima troca deste dispositivo disponível em ${date}.`;
          row.appendChild(notice);
        } else {
          const transfer = document.createElement('button');
          transfer.type = 'button';
          transfer.className = 'fdqr-reset-link';
          transfer.textContent = solo
            ? 'Trocar computador principal (disponível 1x a cada 90 dias)'
            : 'Substituir este computador (1x a cada 30 dias)';
          transfer.addEventListener('click', async () => {
            const warning = solo
              ? 'O computador anterior será desativado e não poderá ser reativado antes de 90 dias. O acesso offline pode continuar até a próxima validação. Confirmar a troca?'
              : 'O computador selecionado será desativado. Este slot só poderá ser trocado novamente após 30 dias. O acesso offline pode continuar até a próxima validação. Confirmar?';
            if (!window.confirm(warning)) return;
            transfer.disabled = true;
            try {
              const nextStatus = await requestJson('/api/account/devices/transfer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ machineId: device.machineId, confirmTransfer: true }),
              });
              setAccountStatus(nextStatus);
              showAccess(nextStatus);
            } catch (error) {
              message.textContent = error.message;
              message.hidden = false;
              transfer.disabled = false;
            }
          });
          row.appendChild(transfer);
        }
        devices.appendChild(row);
      }
      deviceActions = devices;
    }

    if (!status?.session?.authenticated) {
      let authMode = mode;
      let resetStep = 1;
      let resetEmail = '';
      let confirmationEmail = '';
      const authSwitch = document.createElement('div');
      authSwitch.className = 'fdqr-auth-switch';
      authSwitch.setAttribute('role', 'tablist');
      authSwitch.setAttribute('aria-label', 'Acesso à conta');
      const loginTab = document.createElement('button');
      loginTab.className = 'fdqr-auth-tab';
      loginTab.type = 'button';
      loginTab.setAttribute('role', 'tab');
      loginTab.textContent = 'Entrar';
      const signupTab = document.createElement('button');
      signupTab.className = 'fdqr-auth-tab';
      signupTab.type = 'button';
      signupTab.setAttribute('role', 'tab');
      signupTab.textContent = 'Criar conta';
      authSwitch.append(loginTab, signupTab);
      accountPanel.appendChild(authSwitch);

      const form = document.createElement('form');
      form.className = 'fdqr-auth-form';
      form.id = 'fdqr-account-form';
      const emailLabel = document.createElement('label');
      emailLabel.htmlFor = 'fdqr-account-email';
      emailLabel.textContent = 'E-MAIL';
      const email = document.createElement('input');
      email.id = 'fdqr-account-email';
      email.type = 'email';
      email.name = 'email';
      email.autocomplete = 'username';
      email.required = true;
      emailLabel.append(email);

      const passwordLabel = document.createElement('label');
      passwordLabel.htmlFor = 'fdqr-account-password';
      passwordLabel.textContent = 'SENHA';
      const passwordWrap = document.createElement('div');
      passwordWrap.className = 'fdqr-password-wrap';
      const password = document.createElement('input');
      password.id = 'fdqr-account-password';
      password.type = 'password';
      password.name = 'password';
      password.autocomplete = 'current-password';
      password.required = true;
      passwordWrap.appendChild(password);
      const passwordToggle = document.createElement('button');
      passwordToggle.className = 'fdqr-password-toggle';
      passwordToggle.type = 'button';
      passwordToggle.textContent = 'Mostrar';
      passwordToggle.setAttribute('aria-controls', password.id);
      passwordToggle.setAttribute('aria-pressed', 'false');
      passwordToggle.setAttribute('aria-label', 'Mostrar senha');
      passwordToggle.addEventListener('click', () => {
        const visible = password.type === 'password';
        password.type = visible ? 'text' : 'password';
        passwordToggle.textContent = visible ? 'Ocultar' : 'Mostrar';
        passwordToggle.setAttribute('aria-pressed', String(visible));
        passwordToggle.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
      });
      passwordWrap.appendChild(passwordToggle);
      passwordLabel.append(passwordWrap);

      const confirmLabel = document.createElement('label');
      confirmLabel.htmlFor = 'fdqr-account-password-confirm';
      confirmLabel.textContent = 'CONFIRMAR SENHA';
      const confirmPassword = document.createElement('input');
      confirmPassword.id = 'fdqr-account-password-confirm';
      confirmPassword.type = 'password';
      confirmPassword.name = 'password-confirm';
      confirmPassword.autocomplete = 'new-password';
      const confirmPasswordWrap = document.createElement('div');
      confirmPasswordWrap.className = 'fdqr-password-wrap';
      confirmPasswordWrap.appendChild(confirmPassword);
      const confirmPasswordToggle = document.createElement('button');
      confirmPasswordToggle.className = 'fdqr-password-toggle';
      confirmPasswordToggle.type = 'button';
      confirmPasswordToggle.textContent = 'Mostrar';
      confirmPasswordToggle.setAttribute('aria-controls', confirmPassword.id);
      confirmPasswordToggle.setAttribute('aria-pressed', 'false');
      confirmPasswordToggle.setAttribute('aria-label', 'Mostrar senha');
      confirmPasswordToggle.addEventListener('click', () => {
        const visible = confirmPassword.type === 'password';
        confirmPassword.type = visible ? 'text' : 'password';
        confirmPasswordToggle.textContent = visible ? 'Ocultar' : 'Mostrar';
        confirmPasswordToggle.setAttribute('aria-pressed', String(visible));
        confirmPasswordToggle.setAttribute(
          'aria-label',
          visible ? 'Ocultar senha' : 'Mostrar senha',
        );
      });
      confirmPasswordWrap.appendChild(confirmPasswordToggle);
      confirmLabel.append(confirmPasswordWrap);
      const signupLegal = document.createElement('p');
      signupLegal.className = 'fdqr-signup-legal';
      signupLegal.append('Ao criar sua conta, consulte os ');
      for (const [label, url] of [
        ['Termos de Uso', 'https://faderdeck.com.br/termos.html'],
        ['Política de Privacidade', 'https://faderdeck.com.br/privacidade.html'],
      ]) {
        const link = document.createElement('a');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = label;
        if (signupLegal.querySelector('a')) signupLegal.append(' e a ');
        signupLegal.appendChild(link);
      }
      signupLegal.append('.');

      const codeLabel = document.createElement('label');
      codeLabel.htmlFor = 'fdqr-reset-code';
      codeLabel.textContent = 'CÓDIGO DE VERIFICAÇÃO';
      const code = document.createElement('input');
      code.id = 'fdqr-reset-code';
      code.type = 'text';
      code.inputMode = 'numeric';
      code.autocomplete = 'one-time-code';
      code.maxLength = 8;
      code.pattern = '[0-9]{6,8}';
      codeLabel.append(code);

      function createResetPasswordField(id, labelText) {
        const label = document.createElement('label');
        label.htmlFor = id;
        label.textContent = labelText;
        const wrap = document.createElement('div');
        wrap.className = 'fdqr-password-wrap';
        const input = document.createElement('input');
        input.id = id;
        input.type = 'password';
        input.autocomplete = 'new-password';
        input.minLength = 8;
        const toggle = document.createElement('button');
        toggle.className = 'fdqr-password-toggle';
        toggle.type = 'button';
        toggle.textContent = 'Mostrar';
        toggle.setAttribute('aria-controls', id);
        toggle.setAttribute('aria-pressed', 'false');
        toggle.setAttribute('aria-label', 'Mostrar senha');
        toggle.addEventListener('click', () => {
          const visible = input.type === 'password';
          input.type = visible ? 'text' : 'password';
          toggle.textContent = visible ? 'Ocultar' : 'Mostrar';
          toggle.setAttribute('aria-pressed', String(visible));
          toggle.setAttribute('aria-label', visible ? 'Ocultar senha' : 'Mostrar senha');
        });
        wrap.append(input, toggle);
        label.append(wrap);
        return { label, input };
      }

      const newPassword = createResetPasswordField('fdqr-reset-password', 'NOVA SENHA');
      const newPasswordConfirm = createResetPasswordField(
        'fdqr-reset-password-confirm',
        'CONFIRMAR NOVA SENHA',
      );
      const resetActions = document.createElement('div');
      resetActions.className = 'fdqr-access-footer';
      const resend = document.createElement('button');
      resend.type = 'button';
      resend.textContent = 'Reenviar código';
      const changeEmail = document.createElement('button');
      changeEmail.type = 'button';
      changeEmail.textContent = 'Alterar e-mail';
      resetActions.append(resend, changeEmail);

      const rememberLabel = document.createElement('label');
      rememberLabel.className = 'fdqr-remember';
      const remember = document.createElement('input');
      remember.type = 'checkbox';
      remember.checked = true;
      const rememberText = document.createElement('span');
      rememberText.textContent = 'Manter conectado neste computador';
      rememberLabel.append(remember, rememberText);

      const login = document.createElement('button');
      login.className = 'fdqr-act';
      login.type = 'submit';
      const resetLink = document.createElement('button');
      resetLink.className = 'fdqr-reset-link';
      resetLink.type = 'button';
      resetLink.textContent = 'Esqueci minha senha';
      const signupFooter = document.createElement('button');
      signupFooter.className = 'fdqr-reset-link';
      signupFooter.type = 'button';
      signupFooter.textContent = 'Já tenho conta · Entrar';
      const resetFooter = document.createElement('button');
      resetFooter.className = 'fdqr-reset-link';
      resetFooter.type = 'button';
      resetFooter.textContent = 'Voltar para o login';
      const confirmationActions = document.createElement('div');
      confirmationActions.className = 'fdqr-access-footer';
      confirmationActions.hidden = true;
      const confirmed = document.createElement('button');
      confirmed.type = 'button';
      confirmed.textContent = 'Já confirmei / Entrar';
      const resendConfirmation = document.createElement('button');
      resendConfirmation.type = 'button';
      resendConfirmation.textContent = 'Reenviar e-mail';
      confirmationActions.append(confirmed, resendConfirmation);
      confirmed.addEventListener('click', () => {
        confirmationActions.hidden = true;
        password.focus();
      });
      resendConfirmation.addEventListener('click', async () => {
        resendConfirmation.disabled = true;
        try {
          await requestJson('/api/account/signup/resend', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: confirmationEmail }),
          });
          message.textContent = `Enviamos um link de confirmação para ${confirmationEmail}. O link é válido por 24 horas — se você pediu mais de um e-mail, clique sempre no mais recente.`;
          message.classList.remove('fdqr-access-error');
          message.hidden = false;
          confirmationActions.hidden = false;
        } catch (error) {
          message.textContent = error.message;
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          confirmationActions.hidden = false;
        } finally {
          resendConfirmation.disabled = false;
        }
      });

      function updateSignupValidation() {
        if (authMode !== 'signup') return;
        const text =
          password.value && !isValidNewPassword(password.value)
            ? 'A senha deve ter pelo menos 8 caracteres, com letras e números.'
            : confirmPassword.value && password.value !== confirmPassword.value
              ? 'As senhas não coincidem.'
              : '';
        confirmPassword.setCustomValidity(
          confirmPassword.value && password.value !== confirmPassword.value
            ? 'As senhas não coincidem.'
            : '',
        );
        if (text) {
          message.textContent = text;
          message.classList.add('fdqr-access-error');
          message.hidden = false;
        } else if (
          message.textContent === 'As senhas não coincidem.' ||
          message.textContent === 'A senha deve ter pelo menos 8 caracteres, com letras e números.'
        ) {
          message.textContent = '';
          message.hidden = true;
        }
      }
      function isValidNewPassword(value) {
        return value.length >= 8 && /[a-zA-Z]/.test(value) && /[0-9]/.test(value);
      }
      function clearAuthErrorOnInput() {
        if (message.classList.contains('fdqr-access-error')) {
          message.textContent = '';
          message.hidden = true;
          message.classList.remove('fdqr-access-error');
          confirmationActions.hidden = true;
        }
      }
      email.addEventListener('input', clearAuthErrorOnInput);
      password.addEventListener('input', clearAuthErrorOnInput);
      password.addEventListener('input', updateSignupValidation);
      confirmPassword.addEventListener('input', updateSignupValidation);

      function setResetBusy(busy) {
        login.disabled = busy;
        resend.disabled = busy;
        changeEmail.disabled = busy;
        resetFooter.disabled = busy;
      }

      function updateAuthMode({ clearMessage = true } = {}) {
        const signingUp = authMode === 'signup';
        const resetting = authMode === 'reset';
        loginTab.classList.toggle('active', !signingUp && !resetting);
        loginTab.setAttribute('aria-selected', String(!signingUp && !resetting));
        signupTab.classList.toggle('active', signingUp);
        signupTab.setAttribute('aria-selected', String(signingUp));
        authSwitch.hidden = resetting;
        title.textContent = signingUp
          ? 'Criar sua conta'
          : resetting
            ? 'Recuperar acesso'
            : 'Bem-vindo de volta';
        accountMessage.textContent = signingUp
          ? 'Cadastre-se para liberar seu teste grátis de 7 dias. Use pelo menos 8 caracteres, com letras e números; símbolos são opcionais.'
          : resetting
            ? resetStep === 1
              ? 'Informe o e-mail da sua conta.'
              : resetStep === 2
                ? 'Digite o código enviado para o seu e-mail.'
                : 'Use pelo menos 8 caracteres, com letras e números; símbolos são opcionais.'
            : 'Entre com o e-mail da sua conta para ativar o FaderDeck.';
        emailLabel.hidden = resetting && resetStep !== 1;
        email.disabled = emailLabel.hidden;
        email.required = !resetting || resetStep === 1;
        passwordLabel.hidden = resetting;
        password.required = !resetting;
        password.minLength = signingUp ? 8 : 0;
        password.autocomplete = signingUp ? 'new-password' : 'current-password';
        confirmLabel.hidden = !signingUp;
        signupLegal.hidden = !signingUp;
        confirmPassword.required = signingUp;
        rememberLabel.hidden = !(!signingUp && !resetting);
        resetLink.hidden = !(!signingUp && !resetting);
        signupFooter.hidden = !signingUp;
        resetFooter.hidden = !resetting;
        codeLabel.hidden = !resetting || resetStep !== 2;
        code.disabled = codeLabel.hidden;
        code.required = resetting && resetStep === 2;
        newPassword.label.hidden = !resetting || resetStep !== 3;
        newPassword.input.disabled = newPassword.label.hidden;
        newPassword.input.required = resetting && resetStep === 3;
        newPasswordConfirm.label.hidden = !resetting || resetStep !== 3;
        newPasswordConfirm.input.disabled = newPasswordConfirm.label.hidden;
        newPasswordConfirm.input.required = resetting && resetStep === 3;
        resetActions.hidden = !resetting || resetStep !== 2;
        login.textContent = signingUp
          ? 'Criar conta e testar grátis'
          : resetting
            ? resetStep === 1
              ? 'Enviar código de recuperação'
              : resetStep === 2
                ? 'Validar código'
                : 'Salvar nova senha'
            : 'Entrar no FaderDeck';
        login.disabled = false;
        if (clearMessage) {
          message.textContent = '';
          message.hidden = true;
          message.classList.remove('fdqr-access-error');
          message.classList.add('fdqr-access-success');
        }
        password.type = 'password';
        passwordToggle.textContent = 'Mostrar';
        passwordToggle.setAttribute('aria-pressed', 'false');
        passwordToggle.setAttribute('aria-label', 'Mostrar senha');
        password.value = '';
        confirmPassword.value = '';
        confirmPassword.setCustomValidity('');
      }
      loginTab.addEventListener('click', () => {
        confirmationActions.hidden = true;
        authMode = 'login';
        updateAuthMode();
      });
      signupTab.addEventListener('click', () => {
        confirmationActions.hidden = true;
        authMode = 'signup';
        updateAuthMode();
      });
      resetLink.addEventListener('click', () => {
        authMode = 'reset';
        resetStep = 1;
        resetEmail = '';
        code.value = '';
        newPassword.input.value = '';
        newPasswordConfirm.input.value = '';
        updateAuthMode();
        email.focus();
      });
      signupFooter.addEventListener('click', () => {
        authMode = 'login';
        updateAuthMode();
      });
      resetFooter.addEventListener('click', () => {
        authMode = 'login';
        code.value = '';
        newPassword.input.value = '';
        newPasswordConfirm.input.value = '';
        updateAuthMode();
      });
      changeEmail.addEventListener('click', () => {
        resetStep = 1;
        code.value = '';
        updateAuthMode();
        email.focus();
      });
      resend.addEventListener('click', async () => {
        setResetBusy(true);
        try {
          await requestJson('/api/account/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: resetEmail }),
          });
          code.value = '';
          message.textContent = `Código enviado para ${resetEmail}. Verifique sua caixa de entrada.`;
          message.classList.remove('fdqr-access-error');
          message.hidden = false;
          code.focus();
        } catch (error) {
          message.textContent = translateAccountError(error.message, true);
          message.classList.add('fdqr-access-error');
          message.hidden = false;
        } finally {
          setResetBusy(false);
        }
      });
      updateAuthMode({ clearMessage: false });
      form.append(
        emailLabel,
        passwordLabel,
        confirmLabel,
        rememberLabel,
        codeLabel,
        newPassword.label,
        newPasswordConfirm.label,
        login,
        signupLegal,
        resetActions,
      );
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const signingUp = authMode === 'signup';
        const resetting = authMode === 'reset';
        const submittedEmail = email.value.trim();
        confirmationActions.hidden = true;
        message.textContent = '';
        message.hidden = true;
        message.classList.remove('fdqr-access-error');
        message.classList.add('fdqr-access-success');
        if (signingUp && !isValidNewPassword(password.value)) {
          message.textContent = 'A senha deve ter pelo menos 8 caracteres, com letras e números.';
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          return;
        }
        if (signingUp && password.value !== confirmPassword.value) {
          confirmPassword.setCustomValidity('As senhas não coincidem.');
          confirmPassword.reportValidity();
          message.textContent = 'As senhas não coincidem.';
          message.classList.remove('fdqr-access-success');
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          return;
        }
        confirmPassword.setCustomValidity('');
        if (resetting && resetStep === 2 && !/^\d{6,8}$/.test(code.value)) {
          message.textContent = 'O código deve conter de 6 a 8 dígitos numéricos.';
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          return;
        }
        if (resetting && resetStep === 3 && !isValidNewPassword(newPassword.input.value)) {
          message.textContent = 'A senha deve ter pelo menos 8 caracteres, com letras e números.';
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          return;
        }
        if (
          resetting &&
          resetStep === 3 &&
          newPassword.input.value !== newPasswordConfirm.input.value
        ) {
          message.textContent = 'As senhas não coincidem.';
          message.classList.add('fdqr-access-error');
          message.hidden = false;
          return;
        }
        login.disabled = true;
        if (resetting) setResetBusy(true);
        message.textContent = resetting
          ? resetStep === 1
            ? 'Enviando…'
            : resetStep === 2
              ? 'Validando…'
              : 'Salvando…'
          : signingUp
            ? 'Criando conta…'
            : 'Entrando…';
        try {
          if (resetting) {
            if (resetStep === 1) {
              const sentEmail = email.value.trim();
              await requestJson('/api/account/reset-password', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: sentEmail }),
              });
              resetEmail = sentEmail;
              resetStep = 2;
              updateAuthMode();
              message.textContent = `Código enviado para ${resetEmail}. Verifique sua caixa de entrada.`;
              message.hidden = false;
              code.focus();
            } else if (resetStep === 2) {
              await requestJson('/api/account/reset-password/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: resetEmail, code: code.value }),
              });
              resetStep = 3;
              code.value = '';
              updateAuthMode();
              newPassword.input.focus();
            } else {
              await requestJson('/api/account/reset-password/confirm', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: newPassword.input.value }),
              });
              newPassword.input.value = '';
              newPasswordConfirm.input.value = '';
              authMode = 'login';
              updateAuthMode();
              message.textContent = 'Senha alterada com sucesso! Entre com sua nova senha.';
              message.hidden = false;
              password.focus();
            }
            return;
          }

          const accountStatus = await requestJson(
            signingUp ? '/api/account/signup' : '/api/account/login',
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                email: submittedEmail,
                password: password.value,
                ...(!signingUp ? { remember: remember.checked } : {}),
              }),
            },
          );
          password.value = '';
          setAccountStatus(accountStatus);
          if (signingUp && accountStatus.confirmation_required) {
            confirmationEmail = submittedEmail;
            authMode = 'login';
            updateAuthMode({ clearMessage: false });
            message.textContent = `Enviamos um link de confirmação para ${confirmationEmail}. O link é válido por 24 horas — se você pediu mais de um e-mail, clique sempre no mais recente.`;
            message.hidden = false;
            confirmationActions.hidden = false;
            return;
          }
          if (accountStatus.entitlement?.allowed === true) {
            close();
            await open();
          } else {
            showAccess(accountStatus);
          }
        } catch (error) {
          if (signingUp && error.code === 'TRIAL_ACTIVATION_FAILED') {
            const latestStatus = await getAccountStatus(true);
            if (latestStatus?.session?.authenticated) {
              setAccountStatus(latestStatus);
              showAccess(latestStatus, error.message);
              return;
            }
          }
          if (signingUp && error.code === 'USER_ALREADY_EXISTS') {
            authMode = 'login';
            updateAuthMode({ clearMessage: false });
            password.focus();
          }
          message.textContent =
            signingUp && error instanceof TypeError
              ? 'Sem conexão com a internet para criar sua conta. Verifique sua rede e tente novamente.'
              : translateAccountError(error.message, resetting);
          message.classList.add('fdqr-access-error');
          message.classList.remove('fdqr-access-success');
          message.hidden = false;
          if (!signingUp && !resetting && error.code === 'EMAIL_NOT_CONFIRMED') {
            confirmationEmail = submittedEmail;
            const resendButton = document.createElement('button');
            resendButton.type = 'button';
            resendButton.className = 'fdqr-reset-link';
            resendButton.textContent = 'Reenviar e-mail de confirmação';
            resendButton.addEventListener('click', () => resendConfirmation.click());
            message.append(' ', resendButton);
          }
          login.disabled = false;
        } finally {
          if (resetting) setResetBusy(false);
        }
      });
      const footer = document.createElement('div');
      footer.className = 'fdqr-access-footer';
      const purchaseLink = document.createElement('a');
      purchaseLink.href = 'https://faderdeck.com.br/';
      purchaseLink.target = '_blank';
      purchaseLink.rel = 'noopener noreferrer';
      purchaseLink.textContent = 'Comprar uma licença';
      footer.append(resetLink, purchaseLink);
      accountPanel.append(authSwitch, form, confirmationActions, footer, signupFooter, resetFooter);
    }

    if (status?.session?.authenticated && status.trial_available) {
      const startTrial = document.createElement('button');
      startTrial.className = 'fdqr-act';
      startTrial.type = 'button';
      startTrial.textContent = 'Iniciar teste grátis de 7 dias';
      startTrial.addEventListener('click', async () => {
        startTrial.disabled = true;
        message.textContent = 'Iniciando o teste grátis…';
        message.hidden = false;
        message.classList.remove('fdqr-access-error');
        message.classList.add('fdqr-access-success');
        try {
          const nextStatus = await requestJson('/api/account/trial/start', { method: 'POST' });
          setAccountStatus(nextStatus);
          if (nextStatus.entitlement?.allowed === true) {
            close();
            await open();
          } else {
            showAccess(nextStatus);
          }
        } catch (error) {
          message.textContent = error.message;
          message.classList.add('fdqr-access-error');
          message.classList.remove('fdqr-access-success');
          startTrial.disabled = false;
        }
      });
      startTrial.classList.add('fdqr-account-action');
      accountPanel.appendChild(startTrial);
    }

    if (
      status?.session?.authenticated &&
      status.entitlement?.allowed !== true &&
      !status.trial_available
    ) {
      const row = document.createElement('div');
      row.className = 'fdqr-btnrow';
      for (const [plan, label] of [
        ['solo', 'Assinar Plano Solo (R$ 30)'],
        [
          'multi',
          status.entitlement?.plan_code === 'solo_30'
            ? 'Fazer upgrade para Plano Multi (R$ 50)'
            : 'Assinar Plano Multi (R$ 50)',
        ],
      ]) {
        if (
          status.entitlement?.kind === 'license' &&
          (plan === 'solo' || status.entitlement.plan_code === 'multi_50')
        )
          continue;
        const purchase = document.createElement('button');
        purchase.className = 'fdqr-act';
        purchase.type = 'button';
        purchase.textContent = label;
        purchase.addEventListener('click', async () => {
          for (const button of row.querySelectorAll('button')) button.disabled = true;
          message.hidden = false;
          message.classList.remove('fdqr-access-error');
          message.textContent = 'Criando um link seguro de pagamento…';
          try {
            const checkout = await requestJson('/api/account/checkout', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ plan_type: plan }),
            });
            const url = new URL(checkout.checkout_url);
            if (
              url.protocol !== 'https:' ||
              !(url.hostname === 'infinitepay.io' || url.hostname.endsWith('.infinitepay.io')) ||
              url.username ||
              url.password
            ) {
              throw new Error('O provedor retornou um link de checkout inválido.');
            }
            const link = document.createElement('a');
            link.href = url.toString();
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.click();
            message.textContent =
              'Após pagar, escolha Continuar na InfinitePay e verifique o pagamento no site ou aqui.';
          } catch (error) {
            message.textContent = error.message;
            message.classList.add('fdqr-access-error');
          } finally {
            for (const button of row.querySelectorAll('button')) button.disabled = false;
          }
        });
        row.appendChild(purchase);
      }
      accountPanel.appendChild(row);
    }

    if (status?.session?.authenticated && status.entitlement?.allowed !== true) {
      const refresh = document.createElement('button');
      refresh.className = 'fdqr-reset-link';
      refresh.type = 'button';
      refresh.textContent =
        status.entitlement?.plan_code === 'solo_30'
          ? 'Já fiz upgrade / Atualizar licença'
          : 'Já assinei / Atualizar licença';
      refresh.addEventListener('click', async () => {
        refresh.disabled = true;
        message.hidden = false;
        message.classList.remove('fdqr-access-error');
        message.textContent = 'Verificando o pagamento…';
        try {
          const nextStatus = await requestJson('/api/account/payment/reconcile', {
            method: 'POST',
          });
          setAccountStatus(nextStatus);
          if (
            status.entitlement?.plan_code === 'solo_30' &&
            nextStatus.entitlement?.plan_code === 'solo_30'
          ) {
            showAccess(nextStatus, 'Upgrade ainda não confirmado. Aguarde e atualize novamente.');
          } else if (nextStatus.entitlement?.allowed && nextStatus.entitlement.kind === 'license') {
            close();
          } else {
            showAccess(
              nextStatus,
              nextStatus.entitlement?.kind === 'license'
                ? nextStatus.entitlement.message || 'Não foi possível ativar esta licença.'
                : 'Pagamento ainda não confirmado. Tente novamente.',
            );
          }
        } catch (error) {
          message.textContent = error.message;
          message.classList.add('fdqr-access-error');
          refresh.disabled = false;
        }
      });
      accountPanel.appendChild(refresh);
    }

    if (deviceActions) accountPanel.appendChild(deviceActions);

    if (status?.session?.authenticated) {
      const switchAccount = document.createElement('button');
      switchAccount.className = 'fdqr-reset-link';
      switchAccount.type = 'button';
      switchAccount.textContent = 'Trocar de conta';
      switchAccount.addEventListener('click', logoutAccount);
      accountPanel.appendChild(switchAccount);
    }

    if (status?.entitlement?.allowed === true) {
      const continueButton = document.createElement('button');
      continueButton.className = 'fdqr-act';
      continueButton.type = 'button';
      continueButton.textContent = 'Conectar celular';
      continueButton.addEventListener('click', async () => {
        close();
        await open();
      });
      accountPanel.appendChild(continueButton);
    }

    if (pending) {
      for (const control of accountPanel.querySelectorAll('input, button')) control.disabled = true;
      if (retryLogout) {
        const retry = document.createElement('button');
        retry.className = 'fdqr-act';
        retry.type = 'button';
        retry.textContent = 'Tentar sair novamente';
        retry.addEventListener('click', logoutAccount);
        accountPanel.appendChild(retry);
      }
    }
    document.body.appendChild(modal);
    document.addEventListener('keydown', onKey, true);
    if (!status?.session?.authenticated) card.querySelector('input')?.focus();
    else card.querySelector('button')?.focus();
  }

  function getAccountStatus(refresh = false) {
    if (logoutBlocked) return accountStatusPromise;
    if (accountStatusPending || (!refresh && accountStatusPromise)) {
      return accountStatusPromise;
    }

    accountStatusPending = true;
    const generation = accountStatusGeneration;
    accountStatusPromise = requestJson('/api/account/status')
      .then((status) => {
        if (generation !== accountStatusGeneration) return accountStatusPromise;
        publishAccountStatus(status);
        return status;
      })
      .catch((error) => {
        if (generation !== accountStatusGeneration) return accountStatusPromise;
        console.warn('Não foi possível consultar o estado da conta:', error);
        publishAccountStatus(null);
        return null;
      })
      .finally(() => {
        if (generation === accountStatusGeneration) accountStatusPending = false;
      });
    return accountStatusPromise;
  }

  function setAccountStatus(status) {
    accountStatusGeneration += 1;
    accountStatusPending = false;
    accountStatusPromise = Promise.resolve(status);
    publishAccountStatus(status);
  }

  async function open() {
    if (authRequired) {
      const status = await getAccountStatus();
      if (!status?.session?.authenticated || logoutPending) return;
    }
    if (opening) return;
    if (modal?.querySelector('.fdqr-access')) close();
    else if (modal) return;
    opening = true;
    try {
      const account = await getAccountStatus(true);
      if (authRequired || logoutBlocked || account?.app_outdated) return;
      renderAccountIndicator(account);

      modal = cloneTemplate('fdqr-pairing-template');
      const qrModal = modal;
      document.body.appendChild(modal);
      document.addEventListener('keydown', onKey, true);
      modal.addEventListener('click', (event) => {
        if (event.target === modal) close();
      });
      modal.querySelector('.fdqr-x').addEventListener('click', close);
      modal.querySelector('[data-close]').addEventListener('click', close);

      const statusEl = modal.querySelector('.fdqr-status');
      const pairingEl = modal.querySelector('[data-pairing]');
      const isWindows = window.faderDeckMidi?.platform === 'win32';
      const guide = modal.querySelector('.fdqr-midi-guide');
      const connected = modal.querySelector('.fdqr-midi-footer');
      let outputReady = !isWindows;
      const canPair = account?.entitlement?.allowed === true && account?.app_outdated !== true;
      let pairing = null;
      let selectedAddress = '';
      let pairingMode = localStorage.getItem(PAIRING_MODE_KEY) === 'usb' ? 'usb' : 'wifi';
      let pairingGeneration = 0;
      const networkSelect = modal.querySelector('[data-network]');
      const networkChoice = modal.querySelector('[data-network-choice]');
      const networkStatus = modal.querySelector('[data-network-status]');
      const networkModeInputs = [...modal.querySelectorAll('input[name="fdqr-pairing-mode"]')];
      for (const input of networkModeInputs) {
        input.checked = input.value === pairingMode;
        input.addEventListener('change', () => {
          if (!input.checked) return;
          pairingMode = input.value;
          selectedAddress = '';
          localStorage.setItem(PAIRING_MODE_KEY, pairingMode);
          pairing = null;
          networkChoice.hidden = true;
          networkStatus.textContent = 'Procurando conexão…';
          qrModal.querySelector('.fdqr-qr').textContent = 'Procurando conexão…';
          qrModal.querySelector('.fdqr-url').textContent = '';
          qrModal.querySelector('.fdqr-url').hidden = true;
          qrModal.querySelector('[data-copy]').hidden = true;
          void loadPairing();
        });
      }
      modal.querySelector('[data-copy]').addEventListener('click', async () => {
        if (!pairing) return;
        try {
          await navigator.clipboard.writeText(pairing.url);
          statusEl.textContent = 'Link copiado.';
        } catch {
          statusEl.textContent = 'Não consegui copiar; selecione o link acima.';
        }
      });

      function updatePairingVisibility() {
        pairingEl.hidden = !outputReady || !canPair;
        if (!canPair)
          statusEl.textContent =
            'Para ativar o pareamento e o MIDI, entre ou verifique sua licença no indicador de conta.';
        else statusEl.textContent = '';
      }

      updatePairingVisibility();

      async function loadPairing() {
        const generation = ++pairingGeneration;
        if (pairingPollTimer !== null) clearTimeout(pairingPollTimer);
        pairingPollTimer = null;
        try {
          let result;
          try {
            const query = new URLSearchParams({ mode: pairingMode });
            if (selectedAddress) query.set('address', selectedAddress);
            result = await requestJson(`/api/pairing?${query.toString()}`);
          } catch (error) {
            if (modal !== qrModal || generation !== pairingGeneration) return;
            if (error.code !== 'ADDRESS_UNAVAILABLE') throw error;
            selectedAddress = '';
            result = await requestJson(`/api/pairing?mode=${pairingMode}`);
          }
          if (modal !== qrModal || generation !== pairingGeneration) return;
          pairing = result;
          selectedAddress = pairing.ip === '127.0.0.1' ? '' : pairing.ip || '';
          const allAddresses = pairing.addresses || [];
          const addresses = allAddresses.filter((item) =>
            pairingMode === 'usb' ? item.type === 'usb' : item.type === 'lan',
          );
          const previousOptions = [...networkSelect.options]
            .map((option) => option.value)
            .join('|');
          const nextOptions = addresses
            .map((item) => `${item.address}:${item.interface}:${item.type}`)
            .join('|');
          if (networkSelect.dataset.options !== nextOptions || !previousOptions) {
            networkSelect.replaceChildren();
            for (const item of addresses) {
              const option = document.createElement('option');
              option.value = item.address;
              option.textContent = `${item.type === 'usb' ? 'Cabo USB' : 'Wi-Fi'} — ${item.address}`;
              networkSelect.appendChild(option);
            }
            networkSelect.dataset.options = nextOptions;
          }
          networkSelect.disabled = addresses.length === 0;
          networkSelect.value = selectedAddress;
          networkChoice.hidden = pairingMode === 'usb' && addresses.length <= 1;
          const noNetwork = pairing.ip === '127.0.0.1';
          const qr = modal.querySelector('.fdqr-qr');
          qr.replaceChildren();
          if (!noNetwork) {
            const image = document.createElement('img');
            image.alt = 'QR para conectar o celular';
            image.src = pairing.qr;
            qr.appendChild(image);
          }
          modal.querySelector('.fdqr-url').textContent = pairing.url;
          modal.querySelector('.fdqr-url').hidden = noNetwork;
          modal.querySelector('[data-copy]').hidden = noNetwork || !pairing.url;
          networkStatus.textContent = noNetwork
            ? pairingMode === 'usb'
              ? 'Aguardando conexão USB.'
              : 'Sem conexão Wi-Fi ou rede local.'
            : pairingMode === 'usb'
              ? `Cabo USB — ${pairing.ip} (confirme no celular).`
              : `Wi-Fi — ${pairing.ip}`;
          const selected = addresses.find((item) => item.address === selectedAddress);
          modal.querySelector('[data-network-address]').textContent = selected
            ? `${selected.address} (${selected.interface})`
            : 'Nenhum endereço disponível';
          modal.querySelector('[data-network-other]').textContent =
            addresses
              .filter((item) => item.address !== selectedAddress)
              .map((item) => `${item.address} (${item.interface})`)
              .join(' · ') || 'Nenhuma outra interface deste tipo detectada';
        } catch (error) {
          if (modal !== qrModal || generation !== pairingGeneration) return;
          pairing = null;
          selectedAddress = '';
          qrModal.querySelector('.fdqr-qr').replaceChildren();
          qrModal.querySelector('.fdqr-url').textContent = '';
          qrModal.querySelector('.fdqr-url').hidden = true;
          qrModal.querySelector('[data-copy]').hidden = true;
          networkChoice.hidden = true;
          networkStatus.textContent = `Não foi possível atualizar as interfaces: ${error.message}`;
          console.warn('Não foi possível carregar o pareamento:', error);
        } finally {
          if (modal === qrModal && generation === pairingGeneration)
            pairingPollTimer = setTimeout(loadPairing, 8000);
        }
      }
      networkSelect.addEventListener('change', () => {
        selectedAddress = networkSelect.value;
        pairing = null;
        qrModal.querySelector('.fdqr-qr').textContent = 'Atualizando QR…';
        qrModal.querySelector('.fdqr-url').textContent = '';
        qrModal.querySelector('.fdqr-url').hidden = true;
        qrModal.querySelector('[data-copy]').hidden = true;
        void loadPairing();
      });
      modal.querySelector('[data-refresh-network]').addEventListener('click', () => {
        void loadPairing();
      });
      const devicesDetails = modal.querySelector('[data-devices]');
      const devicesStatus = modal.querySelector('[data-devices-status]');
      const devicesList = modal.querySelector('[data-devices-list]');
      async function loadDevices() {
        devicesStatus.textContent = 'Carregando dispositivos…';
        try {
          const result = await requestJson('/api/devices');
          if (modal !== qrModal) return;
          devicesList.replaceChildren();
          devicesStatus.textContent = result.devices.length ? '' : 'Nenhum dispositivo pareado.';
          for (const device of result.devices) {
            const row = document.createElement('p');
            const label = document.createElement('span');
            label.textContent = `Dispositivo ${device.id.slice(0, 8)} `;
            const revoke = document.createElement('button');
            revoke.type = 'button';
            revoke.className = 'fdqr-act sec';
            revoke.textContent = 'Revogar';
            revoke.setAttribute('aria-label', `Revogar dispositivo ${device.id.slice(0, 8)}`);
            revoke.addEventListener('click', async () => {
              if (!window.confirm('Revogar o acesso deste dispositivo?')) return;
              revoke.disabled = true;
              try {
                await requestJson('/api/devices/revoke', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ deviceId: device.id }),
                });
                await loadDevices();
              } catch (error) {
                devicesStatus.textContent = `Não foi possível revogar o acesso: ${error.message}`;
                revoke.disabled = false;
              }
            });
            row.append(label, revoke);
            devicesList.appendChild(row);
          }
        } catch (error) {
          if (modal === qrModal)
            devicesStatus.textContent = `Não foi possível carregar os dispositivos: ${error.message}`;
        }
      }
      devicesDetails.addEventListener('toggle', () => {
        if (devicesDetails.open) void loadDevices();
      });
      if (canPair) void loadPairing();

      if (isWindows || (window.faderDeckMidi?.platform === 'darwin' && canPair)) {
        const select = modal.querySelector('[data-midi-select]');
        const feedback = modal.querySelector('[data-midi-feedback]');
        const autoName = modal.querySelector('[data-midi-auto]');
        const advanced = modal.querySelector('[data-midi-advanced]');
        const choice = modal.querySelector('[data-midi-choice]');
        let advancedOpen = false;
        let refreshGeneration = 0;
        let currentPorts;
        async function refreshMidi() {
          const generation = ++refreshGeneration;
          if (midiPollTimer !== null) clearTimeout(midiPollTimer);
          midiPollTimer = null;
          try {
            const ports = isWindows
              ? await window.faderDeckMidi.status()
              : await requestJson('/api/ports');
            if (modal !== qrModal || generation !== refreshGeneration) return;
            if (ports.warning) throw new Error(ports.warning);
            currentPorts = ports;
            const outputName = isWindows
              ? ports.outputName
              : ports.outputs.find((port) => port.index === ports.outputIndex)?.name;
            if (isWindows) outputReady = Boolean(outputName);
            guide.hidden = !isWindows || outputReady;
            connected.hidden = !outputName && ports.outputs.length === 0;
            // -2 = VIRTUAL_OUTPUT_INDEX (bridge/midi-manager.cjs): no Mac a porta
            // virtual já nasce criada e selecionada (ou restaurada a preferência
            // salva), então o seletor expandido é só um ajuste avançado.
            const automaticMacOutput =
              window.faderDeckMidi?.platform === 'darwin' &&
              ports.outputIndex === -2 &&
              Boolean(outputName);
            if (!automaticMacOutput) advancedOpen = false;
            autoName.hidden = !automaticMacOutput;
            if (automaticMacOutput) autoName.textContent = `Saída MIDI automática: ${outputName}`;
            advanced.hidden = !automaticMacOutput;
            advanced.setAttribute('aria-expanded', String(advancedOpen));
            choice.hidden = automaticMacOutput && !advancedOpen;
            if (!connected.hidden) {
              select.replaceChildren();
              if (!outputName) {
                const placeholder = document.createElement('option');
                placeholder.value = '';
                placeholder.textContent = 'Selecione uma saída';
                placeholder.disabled = true;
                placeholder.selected = true;
                select.appendChild(placeholder);
              }
              for (const port of ports.outputs) {
                const option = document.createElement('option');
                option.value = String(port.index);
                option.textContent = port.name;
                option.selected = port.index === ports.outputIndex;
                select.appendChild(option);
              }
            }
            updatePairingVisibility();
            if (isWindows && !outputReady && modal === qrModal)
              midiPollTimer = setTimeout(refreshMidi, 1500);
            return outputName;
          } catch (error) {
            if (modal !== qrModal || generation !== refreshGeneration) return;
            if (isWindows) outputReady = false;
            guide.hidden = true;
            connected.hidden = true;
            updatePairingVisibility();
            statusEl.textContent = `Não foi possível consultar as portas MIDI: ${error.message}`;
          }
          if (isWindows && !outputReady && modal === qrModal)
            midiPollTimer = setTimeout(refreshMidi, 1500);
          return null;
        }
        qrModal.querySelector('[data-loopmidi]').addEventListener('click', async () => {
          try {
            await window.faderDeckMidi.openLoopMidi();
          } catch (error) {
            statusEl.textContent = `Não foi possível abrir o site do loopMIDI: ${error.message}`;
          }
        });
        advanced.addEventListener('click', () => {
          advancedOpen = !advancedOpen;
          advanced.setAttribute('aria-expanded', String(advancedOpen));
          choice.hidden = !advancedOpen;
        });
        select.addEventListener('change', async () => {
          advancedOpen = false;
          if (midiPollTimer !== null) clearTimeout(midiPollTimer);
          midiPollTimer = null;
          refreshGeneration += 1;
          select.disabled = true;
          feedback.textContent = '';
          try {
            const port = currentPorts.outputs.find((item) => String(item.index) === select.value);
            if (!port) throw new Error('A saída MIDI selecionada não está mais disponível.');
            if (isWindows) {
              await window.faderDeckMidi.selectOutput(port.name);
            } else {
              await requestJson('/api/ports/select', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  outputIndex: Number(select.value),
                  inputIndex: currentPorts.inputIndex,
                }),
              });
            }
            if (modal !== qrModal) return;
            const selectedName = await refreshMidi();
            if (modal === qrModal && selectedName === port.name)
              feedback.textContent = 'Alterada ✓';
            else if (modal === qrModal && selectedName !== null)
              statusEl.textContent = 'Não foi possível confirmar a saída MIDI selecionada.';
          } catch (error) {
            if (modal === qrModal) {
              await refreshMidi();
              statusEl.textContent = `Não foi possível selecionar a saída MIDI: ${error.message}`;
            }
          } finally {
            if (modal === qrModal) select.disabled = false;
          }
        });
        void refreshMidi();
      }
    } finally {
      opening = false;
    }
  }

  let toastTimer;
  window.addEventListener('faderdeck:mobile-connected', () => {
    if (modal && !modal.querySelector('.fdqr-access')) close();
    let toast = document.querySelector('.fdqr-connected-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.className = 'fdqr-connected-toast';
      toast.setAttribute('role', 'status');
      toast.innerHTML = '<span aria-hidden="true">✓</span>Dispositivo conectado';
      document.body.appendChild(toast);
    }
    toast.classList.remove('fdqr-fading');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.classList.add('fdqr-fading');
      toastTimer = setTimeout(() => toast.remove(), 300);
    }, 2500);
  });

  function railUsable(rail) {
    if (!rail) return false;
    try {
      return getComputedStyle(rail).display !== 'none';
    } catch {
      return true;
    }
  }

  let guideDialog = null;
  function openGuide() {
    if (authRequired) return;
    if (!guideDialog) {
      guideDialog = document.createElement('dialog');
      guideDialog.className = 'fd-guide-dialog';
      guideDialog.setAttribute('aria-labelledby', 'fd-guide-title');
      guideDialog.innerHTML =
        '<div class="fd-guide-header"><span id="fd-guide-title">Guia rápido e MIDI Learn</span>' +
        '<button type="button" class="fd-guide-close">Fechar</button></div>' +
        '<iframe title="Guia rápido e MIDI Learn" src="/guia-midi-windows.html"></iframe>';
      document.body.appendChild(guideDialog);
      guideDialog
        .querySelector('.fd-guide-close')
        .addEventListener('click', () => guideDialog.close());
      guideDialog.querySelector('iframe').addEventListener('load', (event) => {
        const frameDocument = event.currentTarget.contentDocument;
        if (frameDocument) {
          frameDocument.addEventListener('keydown', (keyEvent) => {
            if (keyEvent.key === 'Escape') guideDialog.close();
          });
        }
      });
    }
    if (!guideDialog.open) guideDialog.showModal();
  }

  function ensureButton() {
    const stage = !!document.querySelector('.stage-mode');
    const rail = document.querySelector('.page-rail');
    let button = document.getElementById('fdqr-btn');
    if (!button) {
      button = document.createElement('button');
      button.id = 'fdqr-btn';
      button.type = 'button';
      button.title = 'Conectar celular (QR) · ⌘K';
      button.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM20 14v3M14 20h3M20 20h1"/></svg><span>Conectar celular</span>';
      button.addEventListener('click', open);
    }
    button.style.display = stage ? 'none' : '';
    if (railUsable(rail)) {
      if (button.className !== 'fdqr-rail') button.className = 'fdqr-rail';
      const footer = rail.querySelector('.rail-footer');
      if (footer) {
        footer.setAttribute('role', 'button');
        footer.setAttribute('tabindex', '0');
        if (button.parentElement !== rail || button.nextElementSibling !== footer)
          rail.insertBefore(button, footer);
      } else if (button.parentElement !== rail) rail.appendChild(button);
    } else {
      if (button.className !== 'fdqr-float') button.className = 'fdqr-float';
      if (button.parentElement !== document.body) document.body.appendChild(button);
    }
  }

  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      ensureButton();
    });
  };
  new MutationObserver(schedule).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class'],
  });
  window.addEventListener('resize', schedule);
  ensureButton();

  document.addEventListener('click', (event) => {
    if (event.target.closest('.rail-footer[role="button"]')) openGuide();
  });
  document.addEventListener('keydown', (event) => {
    if (
      (event.key === 'Enter' || event.key === ' ') &&
      event.target.closest('.rail-footer[role="button"]')
    ) {
      event.preventDefault();
      openGuide();
    }
  });
  window.__fdShowQr = open;
  document.addEventListener(
    'click',
    (event) => {
      if (!event.target.closest('.midi-status-pill')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      open();
    },
    true,
  );
  window.__fdGetAccountStatus = getAccountStatus;
  window.__fdAccountOverlayBusy = () => opening || !!modal;
  showAccess(null, 'Verificando sua conta…', { pending: true });
  getAccountStatus().then((status) => {
    if (status?.app_outdated === true) return;
    if (status?.session?.authenticated) close();
    else
      showAccess(
        status,
        status ? '' : 'Não foi possível consultar a conta. Verifique a conexão e tente novamente.',
        { mode: status && !status.has_logged_in_before ? 'signup' : 'login' },
      );
  });
})();
