import { createClient } from '@supabase/supabase-js';
import { trapDialogKeys } from './dialog.js';

const feedback = document.querySelector('#auth-feedback');
const feedbackMessage = document.querySelector('#auth-feedback-message');
const confirmationResend = document.querySelector('#auth-confirmation-resend');
const confirmationEmail = document.querySelector('#auth-confirmation-email');
const confirmationSubmit = document.querySelector('#auth-confirmation-submit');
const confirmationResult = document.querySelector('#auth-confirmation-result');
const recoveryModal = document.querySelector('#password-recovery-modal');
const recoveryForm = document.querySelector('#password-recovery-form');
const recoveryError = document.querySelector('#password-recovery-error');
const recoverySubmit = document.querySelector('#password-recovery-submit');
const newPasswordInput = document.querySelector('#new-password');
const confirmPasswordInput = document.querySelector('#confirm-new-password');
let recoveryOpener = null;
const queryParams = new URLSearchParams(window.location.search);
const hashParams = new URLSearchParams(window.location.hash.slice(1));
const callbackType = queryParams.get('type') || hashParams.get('type') || '';
const callbackError = queryParams.get('error_description') || hashParams.get('error_description');
const callbackErrorCode = queryParams.get('error_code') || hashParams.get('error_code');
const hasAuthCallback =
  ['code', 'error', 'error_code', 'error_description', 'token_hash'].some((key) =>
    queryParams.has(key),
  ) ||
  ['access_token', 'refresh_token', 'error', 'error_code', 'error_description', 'token_hash'].some(
    (key) => hashParams.has(key),
  ) ||
  ['signup', 'email', 'recovery'].includes(callbackType);
const invalidLinkMessage =
  'Este link expirou ou é inválido. Solicite uma nova recuperação de senha pelo aplicativo FaderDeck.';
const expiredLinkMessage =
  'Este link de confirmação ou acesso expirou (ou já foi substituído por um envio mais recente).';
const confirmationMessage =
  'E-mail confirmado com sucesso! Sua conta está ativa — você já pode abrir o aplicativo FaderDeck e entrar para iniciar seu teste grátis de 7 dias.';
const passwordUpdatedMessage =
  'Senha alterada com sucesso! Volte ao aplicativo FaderDeck e entre com sua nova senha.';
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
const supabase =
  supabaseUrl && supabasePublishableKey
    ? createClient(supabaseUrl, supabasePublishableKey, {
        auth: {
          detectSessionInUrl: true,
          persistSession: true,
          autoRefreshToken: true,
        },
      })
    : null;

function showAuthFeedback(message, state = 'success') {
  document.querySelector('#payment-confirmation-details').hidden = true;
  confirmationResend.hidden = true;
  confirmationResult.hidden = true;
  feedbackMessage.textContent = message;
  feedback.dataset.state = state;
  feedback.hidden = false;
}

function clearAuthFeedback() {
  feedback.hidden = true;
  feedbackMessage.textContent = '';
  confirmationResend.hidden = true;
  confirmationResult.hidden = true;
}

function showExpiredLink() {
  showAuthFeedback(expiredLinkMessage, 'error');
  confirmationResend.hidden = false;
}

function clearAuthCallbackUrl() {
  window.history.replaceState(window.history.state, document.title, window.location.pathname);
}

function showPasswordRecoveryModal() {
  if (recoveryModal.hidden) recoveryOpener = document.activeElement;
  recoveryModal.hidden = false;
  document.body.classList.add('auth-modal-open');
  window.requestAnimationFrame(() => newPasswordInput.focus());
}

function closePasswordRecoveryModal() {
  recoveryModal.hidden = true;
  document.body.classList.remove('auth-modal-open');
  recoveryForm.reset();
  recoveryError.textContent = '';
  recoveryError.hidden = true;
  confirmPasswordInput.setCustomValidity('');
  if (recoveryOpener?.isConnected) recoveryOpener.focus();
  recoveryOpener = null;
}

document
  .querySelector('#password-recovery-close')
  .addEventListener('click', closePasswordRecoveryModal);
recoveryModal.addEventListener('keydown', (event) =>
  trapDialogKeys(event, recoveryModal, closePasswordRecoveryModal),
);

function callbackFailureMessage(error) {
  const message = String(error?.message || '').toLowerCase();
  if (error?.code === 'weak_password' || /password should be|weak password/.test(message)) {
    return 'Use pelo menos 8 caracteres, com letras e números.';
  }
  if (/expired|invalid|otp|token|code/.test(message)) return invalidLinkMessage;
  return 'Não foi possível processar o link. Verifique sua conexão e, se necessário, solicite outro pelo aplicativo FaderDeck.';
}

function isExpiredLink(code, message) {
  return code === 'otp_expired' || /expired/i.test(String(message || ''));
}

async function processAuthCallback() {
  if (!hasAuthCallback) return;

  if (callbackError || callbackErrorCode || queryParams.has('error') || hashParams.has('error')) {
    clearAuthCallbackUrl();
    if (isExpiredLink(callbackErrorCode, callbackError)) showExpiredLink();
    else showAuthFeedback(callbackFailureMessage({ message: callbackError }), 'error');
    return;
  }

  if (!supabase) {
    clearAuthCallbackUrl();
    showAuthFeedback(
      'A autenticação deste site ainda não está configurada. Entre em contato com o suporte do FaderDeck.',
      'error',
    );
    return;
  }

  try {
    const { error: initializationError } = await supabase.auth.initialize();
    if (initializationError) throw initializationError;

    const {
      data: { session },
      error: sessionError,
    } = await supabase.auth.getSession();
    if (sessionError) throw sessionError;

    clearAuthCallbackUrl();
    if (callbackType === 'recovery') {
      if (!session) throw new Error('Recovery callback did not establish a session.');
      showPasswordRecoveryModal();
    } else if (callbackType === 'signup' || callbackType === 'email') {
      showAuthFeedback(
        session?.user?.user_metadata?.checkout_signup
          ? 'E-mail confirmado com sucesso! Volte aos planos para continuar sua compra.'
          : confirmationMessage,
      );
    } else if (!session) {
      throw new Error('Auth callback did not establish a session.');
    }
  } catch (error) {
    clearAuthCallbackUrl();
    if (callbackType === 'recovery') closePasswordRecoveryModal();
    if (isExpiredLink(error?.code, error?.message)) showExpiredLink();
    else showAuthFeedback(callbackFailureMessage(error), 'error');
  }
}

document.querySelector('#auth-feedback-close').addEventListener('click', clearAuthFeedback);

confirmationResend.addEventListener('submit', async (event) => {
  event.preventDefault();
  confirmationSubmit.disabled = true;
  confirmationResult.hidden = true;
  try {
    if (!supabase) throw new Error('Supabase Auth is not configured.');
    const { error } = await supabase.auth.resend({
      type: 'signup',
      email: confirmationEmail.value.trim(),
      options: { emailRedirectTo: window.location.origin + '/' },
    });
    if (error) throw error;
    confirmationResult.textContent =
      'Se o cadastro estiver pendente, enviaremos um novo link de confirmação. Use o e-mail mais recente.';
  } catch {
    confirmationResult.textContent =
      'Não foi possível reenviar o link de confirmação. Verifique o e-mail e tente novamente.';
  } finally {
    confirmationResult.hidden = false;
    confirmationSubmit.disabled = false;
  }
});

if (supabase) {
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') showPasswordRecoveryModal();
  });
}

confirmPasswordInput.addEventListener('input', () => {
  confirmPasswordInput.setCustomValidity('');
});

recoveryForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (newPasswordInput.value !== confirmPasswordInput.value) {
    confirmPasswordInput.setCustomValidity('As senhas não coincidem.');
    confirmPasswordInput.reportValidity();
    return;
  }

  confirmPasswordInput.setCustomValidity('');
  recoveryError.hidden = true;
  recoverySubmit.disabled = true;
  recoverySubmit.textContent = 'Salvando…';

  try {
    if (!supabase) throw new Error('Supabase Auth is not configured.');
    const { error: updateError } = await supabase.auth.updateUser({
      password: newPasswordInput.value,
    });
    if (updateError) throw updateError;

    const { error: signOutError } = await supabase.auth.signOut();
    closePasswordRecoveryModal();
    if (signOutError) {
      showAuthFeedback(
        'Sua senha foi alterada, mas não foi possível encerrar esta sessão. Feche esta página e entre no aplicativo com sua nova senha.',
        'error',
      );
      return;
    }
    showAuthFeedback(passwordUpdatedMessage);
  } catch (error) {
    recoveryError.textContent = callbackFailureMessage(error);
    recoveryError.hidden = false;
  } finally {
    recoverySubmit.disabled = false;
    recoverySubmit.textContent = 'Salvar nova senha';
  }
});

processAuthCallback();

export { supabase };
