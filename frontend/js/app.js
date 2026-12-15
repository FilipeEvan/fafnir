(function (global) {
  'use strict';

  const Config = global.FafnirConfig;
  const API = global.FafnirAPI;

  const MOBILE_BREAKPOINT = 960;

  const SECTION_META = {
    produtos: {
      title: 'Produtos',
      subtitle: 'Cadastre e gerencie o catálogo de itens monitorados',
    },
    dispositivos: {
      title: 'Dispositivos',
      subtitle: 'Acompanhe o status, capacidade e vínculos dos dispositivos IoT',
    },
    entrada: {
      title: 'Nova Entrada de Estoque',
      subtitle: 'Registre entradas para pesagem automática no dispositivo',
    },
    historico: {
      title: 'Histórico de Movimentações',
      subtitle: 'Consulte entradas, saídas, ajustes e pesagens pendentes',
    },
    empresa: {
      title: 'Dados da Empresa',
      subtitle: 'Informações cadastrais da empresa vinculada à sua conta',
    },
  };

  const state = {
    user: null,
    activeSection: 'produtos',
    sidebarOpen: true,
    wasMobileViewport: false,
    theme: 'light',
    produtos: [],
    dispositivos: [],
    lancamentos: [],
    empresa: null,
    produtosSearch: '',
    editingProdutoId: null,
    historicoFilter: 'TODOS',
    pendingDeleteProduto: null,
  };

  let dispositivosRequestSeq = 0;
  let empresaRequestSeq = 0;

  const els = {};

  /* ==========================================================================
     Utilitários de Formatação, Data UTC -> America/Sao_Paulo e Segurança
     ========================================================================== */

  function escapeHtml(value) {
    if (value === null || value === undefined) {
      return '';
    }
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /**
   * Converte datas vindas da API em ISO UTC (com ou sem sufixo "Z") em objeto Date UTC.
   */
  function parseUtcDate(value) {
    if (value === null || value === undefined || value === '') {
      return null;
    }

    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value;
    }

    if (typeof value === 'number') {
      const fromNum = new Date(value);
      return Number.isNaN(fromNum.getTime()) ? null : fromNum;
    }

    if (Array.isArray(value) && value.length >= 3) {
      const year = Number(value[0]);
      const month = Number(value[1]) - 1;
      const day = Number(value[2]);
      const hour = Number(value[3] || 0);
      const minute = Number(value[4] || 0);
      const second = Number(value[5] || 0);
      const ms = value[6] ? Math.floor(Number(value[6]) / 1000000) : 0;
      const fromArr = new Date(Date.UTC(year, month, day, hour, minute, second, ms));
      return Number.isNaN(fromArr.getTime()) ? null : fromArr;
    }

    if (typeof value !== 'string') {
      return null;
    }

    let normalized = value.trim();
    if (!normalized) {
      return null;
    }

    // Substitui espaço entre data e hora por 'T' caso venha em formato SQL
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(normalized)) {
      normalized = normalized.replace(' ', 'T');
    }

    // Trunca nanossegundos/microssegundos para milissegundos (3 dígitos)
    normalized = normalized.replace(/(\.\d{3})\d+/, '$1');

    // Se vier somente data (YYYY-MM-DD), assume 00:00:00Z
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
      normalized += 'T00:00:00Z';
    } else if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(normalized)) {
      // Sem indicador de fuso -> trata explicitamente como UTC
      normalized += 'Z';
    }

    const parsed = new Date(normalized);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  /**
   * Formata datas UTC para America/Sao_Paulo no padrão exato dd/MM/yyyy HH:mm:ss.
   */
  function formatDateTimeBR(value) {
    const date = parseUtcDate(value);
    if (!date) {
      return '—';
    }

    try {
      const formatter = new Intl.DateTimeFormat('pt-BR', {
        timeZone: Config.TIMEZONE,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      });

      const parts = formatter.formatToParts(date);
      const map = {};
      parts.forEach(function (part) {
        map[part.type] = part.value;
      });

      const hour = map.hour === '24' ? '00' : map.hour;
      return (
        map.day +
        '/' +
        map.month +
        '/' +
        map.year +
        ' ' +
        hour +
        ':' +
        map.minute +
        ':' +
        map.second
      );
    } catch (_err) {
      return date.toLocaleString('pt-BR');
    }
  }

  function sortByCriadoEmDesc(items) {
    return items.slice().sort(function (a, b) {
      const timeA = parseUtcDate(a && (a.criadoEm || a.dataCriacao || a.createdAt));
      const timeB = parseUtcDate(b && (b.criadoEm || b.dataCriacao || b.createdAt));
      const msA = timeA ? timeA.getTime() : 0;
      const msB = timeB ? timeB.getTime() : 0;
      return msB - msA;
    });
  }

  function parseDecimalValue(value, defaultValue) {
    const fallback = defaultValue !== undefined ? defaultValue : 0;
    if (value === null || value === undefined) {
      return fallback;
    }
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : fallback;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) {
        return fallback;
      }
      const normalized =
        trimmed.indexOf(',') !== -1 && trimmed.indexOf('.') === -1
          ? trimmed.replace(',', '.')
          : trimmed;
      const parsed = Number(normalized);
      return Number.isFinite(parsed) ? parsed : fallback;
    }
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function formatWeightKg(value) {
    const num = parseDecimalValue(value, 0);
    return (
      new Intl.NumberFormat('pt-BR', {
        minimumFractionDigits: 3,
        maximumFractionDigits: 3,
      }).format(num) + ' kg'
    );
  }

  function formatNumber(value, maxDecimals) {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    const num = Number(value);
    if (Number.isNaN(num)) {
      return '—';
    }
    return new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: maxDecimals !== undefined ? maxDecimals : 3,
    }).format(num);
  }

  function formatInteger(value) {
    if (value === null || value === undefined || value === '') {
      return '—';
    }
    const num = Number(value);
    if (Number.isNaN(num)) {
      return '—';
    }
    return new Intl.NumberFormat('pt-BR', {
      maximumFractionDigits: 0,
    }).format(Math.trunc(num));
  }

  function formatDocumento(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    const raw = String(value).trim();
    if (!raw) {
      return '—';
    }
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 14) {
      return (
        digits.slice(0, 2) +
        '.' +
        digits.slice(2, 5) +
        '.' +
        digits.slice(5, 8) +
        '/' +
        digits.slice(8, 12) +
        '-' +
        digits.slice(12, 14)
      );
    }
    if (digits.length === 11) {
      return (
        digits.slice(0, 3) +
        '.' +
        digits.slice(3, 6) +
        '.' +
        digits.slice(6, 9) +
        '-' +
        digits.slice(9, 11)
      );
    }
    return raw;
  }

  function getDocumentoLabel(key, value) {
    if (key === 'cnpj') {
      return 'CNPJ';
    }
    if (key === 'cpf') {
      return 'CPF';
    }
    if (value !== null && value !== undefined) {
      const digits = String(value).replace(/\D/g, '');
      if (digits.length === 14) {
        return 'CNPJ';
      }
      if (digits.length === 11) {
        return 'CPF';
      }
    }
    return key === 'cpfCnpj' ? 'CPF / CNPJ' : 'Documento';
  }

  function formatCep(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    const raw = String(value).trim();
    if (!raw) {
      return '—';
    }
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 8) {
      return digits.slice(0, 5) + '-' + digits.slice(5, 8);
    }
    return raw;
  }

  function formatPhoneBR(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    const raw = String(value).trim();
    if (!raw) {
      return '—';
    }
    const digits = raw.replace(/\D/g, '');
    if (digits.length === 11) {
      if (digits.indexOf('0800') === 0 || digits.indexOf('0300') === 0) {
        return digits.slice(0, 4) + ' ' + digits.slice(4, 7) + ' ' + digits.slice(7, 11);
      }
      return '(' + digits.slice(0, 2) + ') ' + digits.slice(2, 7) + '-' + digits.slice(7, 11);
    }
    if (digits.length === 10) {
      return '(' + digits.slice(0, 2) + ') ' + digits.slice(2, 6) + '-' + digits.slice(6, 10);
    }
    if (digits.length === 13 && digits.indexOf('55') === 0) {
      return '+55 (' + digits.slice(2, 4) + ') ' + digits.slice(4, 9) + '-' + digits.slice(9, 13);
    }
    if (digits.length === 12 && digits.indexOf('55') === 0) {
      return '+55 (' + digits.slice(2, 4) + ') ' + digits.slice(4, 8) + '-' + digits.slice(8, 12);
    }
    if (digits.length === 9) {
      return digits.slice(0, 5) + '-' + digits.slice(5, 9);
    }
    if (digits.length === 8) {
      return digits.slice(0, 4) + '-' + digits.slice(4, 8);
    }
    return raw;
  }

  function formatDateOnlyBR(value) {
    if (typeof value !== 'string') {
      return '—';
    }
    const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      return '—';
    }
    return match[3] + '/' + match[2] + '/' + match[1];
  }

  function isIsoDateTimeString(value) {
    if (typeof value !== 'string') {
      return false;
    }
    return /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i.test(value.trim());
  }

  function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date);
  }

  function getInitials(name) {
    if (!name) {
      return 'U';
    }
    const cleaned = String(name).trim();
    if (!cleaned) {
      return 'U';
    }
    const parts = cleaned.split(/[\s@._-]+/).filter(Boolean);
    if (parts.length >= 2) {
      return (parts[0][0] + parts[1][0]).toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase();
  }

  function buildProdutoMap() {
    const map = new Map();
    state.produtos.forEach(function (produto) {
      if (produto && produto.id !== undefined && produto.id !== null) {
        map.set(String(produto.id), produto);
      }
    });
    return map;
  }

  function resolveProdutoNome(item, produtoMap) {
    if (!item) {
      return '';
    }
    if (item.produto && item.produto.nome) {
      return item.produto.nome;
    }
    if (item.produtoNome) {
      return item.produtoNome;
    }
    const refId =
      item.produtoId !== undefined && item.produtoId !== null
        ? item.produtoId
        : item.produto && item.produto.id !== undefined && item.produto.id !== null
          ? item.produto.id
          : null;

    if (refId !== null) {
      const found = produtoMap.get(String(refId));
      if (found && found.nome) {
        return found.nome;
      }
    }
    return '';
  }

  /* ==========================================================================
     Feedback Visual: Toasts, Loading e Validação de Formulários
     ========================================================================== */

  function getToastIconSvg(type) {
    if (type === 'success') {
      return '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>';
    }
    if (type === 'error') {
      return '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>';
    }
    if (type === 'warning') {
      return '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>';
    }
    return '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>';
  }

  function showToast(message, type, title, duration) {
    if (!els.toastContainer) {
      return;
    }

    const toastType = type || 'info';
    const defaultTitles = {
      success: 'Sucesso',
      error: 'Erro',
      warning: 'Atenção',
      info: 'Informação',
    };
    const toastTitle = title || defaultTitles[toastType] || 'Aviso';
    const ttl = duration !== undefined ? duration : toastType === 'error' ? 6500 : 5000;

    const toast = document.createElement('div');
    toast.className = 'toast toast-' + toastType;
    toast.setAttribute('role', toastType === 'error' ? 'alert' : 'status');
    toast.innerHTML =
      getToastIconSvg(toastType) +
      '<div class="toast-body">' +
      '<strong class="toast-title">' +
      escapeHtml(toastTitle) +
      '</strong>' +
      '<div class="toast-message">' +
      escapeHtml(message) +
      '</div>' +
      '</div>' +
      '<button type="button" class="toast-close" aria-label="Fechar notificação">' +
      '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
      '<line x1="18" y1="6" x2="6" y2="18"></line>' +
      '<line x1="6" y1="6" x2="18" y2="18"></line>' +
      '</svg>' +
      '</button>';

    let closed = false;
    function dismiss() {
      if (closed) {
        return;
      }
      closed = true;
      toast.classList.add('is-closing');
      setTimeout(function () {
        if (toast.parentNode) {
          toast.parentNode.removeChild(toast);
        }
      }, 200);
    }

    const closeBtn = toast.querySelector('.toast-close');
    if (closeBtn) {
      closeBtn.addEventListener('click', dismiss);
    }

    els.toastContainer.appendChild(toast);

    if (ttl > 0) {
      setTimeout(dismiss, ttl);
    }
  }

  function setButtonLoading(button, isLoading, loadingText) {
    if (!button) {
      return;
    }
    const labelEl = button.querySelector('.btn-label');
    if (isLoading) {
      button.disabled = true;
      button.classList.add('is-loading');
      if (labelEl) {
        if (!button.dataset.originalLabel) {
          button.dataset.originalLabel = labelEl.textContent;
        }
        if (loadingText) {
          labelEl.textContent = loadingText;
        }
      }
    } else {
      button.disabled = false;
      button.classList.remove('is-loading');
      if (labelEl && button.dataset.originalLabel) {
        labelEl.textContent = button.dataset.originalLabel;
        delete button.dataset.originalLabel;
      }
    }
  }

  function setFieldError(inputEl, errorEl, message) {
    if (inputEl) {
      inputEl.classList.toggle('is-invalid', Boolean(message));
      inputEl.setAttribute('aria-invalid', message ? 'true' : 'false');
    }
    if (errorEl) {
      errorEl.textContent = message || '';
    }
  }

  function clearFormErrors(formEl) {
    if (!formEl) {
      return;
    }
    formEl.querySelectorAll('.is-invalid').forEach(function (field) {
      field.classList.remove('is-invalid');
      field.setAttribute('aria-invalid', 'false');
    });
    formEl.querySelectorAll('.field-error').forEach(function (err) {
      err.textContent = '';
    });
  }

  function attachAutoClearErrors(formEl) {
    if (!formEl) {
      return;
    }
    formEl.addEventListener('input', function (event) {
      const target = event.target;
      if (target && target.classList && target.classList.contains('is-invalid')) {
        target.classList.remove('is-invalid');
        target.setAttribute('aria-invalid', 'false');
        const errEl = document.getElementById(target.id + '-error');
        if (errEl) {
          errEl.textContent = '';
        }
      }
    });
    formEl.addEventListener('change', function (event) {
      const target = event.target;
      if (target && target.classList && target.classList.contains('is-invalid')) {
        target.classList.remove('is-invalid');
        target.setAttribute('aria-invalid', 'false');
        const errEl = document.getElementById(target.id + '-error');
        if (errEl) {
          errEl.textContent = '';
        }
      }
    });
  }

  function handleApiError(err, fallbackMessage) {
    // 401 em rotas autenticadas já é tratado globalmente pelo handler de sessão expirada
    if (err && err.isUnauthorized) {
      return;
    }
    const msg = (err && err.message) || fallbackMessage || 'Ocorreu um erro inesperado.';
    showToast(msg, 'error');
  }

  /* ==========================================================================
     Autenticação & Controle de Sessão
     ========================================================================== */

  function resetAppState() {
    state.user = null;
    state.produtos = [];
    state.dispositivos = [];
    state.lancamentos = [];
    state.empresa = null;
    state.produtosSearch = '';
    state.editingProdutoId = null;
    state.historicoFilter = 'TODOS';
    state.pendingDeleteProduto = null;
    dispositivosRequestSeq += 1;
    empresaRequestSeq += 1;

    if (els.produtosSearch) {
      els.produtosSearch.value = '';
    }
    if (els.filterPills) {
      els.filterPills.forEach(function (pill) {
        pill.classList.toggle('active', pill.dataset.filter === 'TODOS');
      });
    }
    if (els.sidebarBrandBtn) {
      els.sidebarBrandBtn.classList.remove('active');
      els.sidebarBrandBtn.removeAttribute('aria-current');
    }
    if (els.empresaContent) {
      els.empresaContent.innerHTML = '';
      els.empresaContent.classList.remove('is-refreshing');
    }
    renderEmpresaHero(null);
    exitProdutoEditMode();
    closeConfirmModal();
    setSidebarOpen(false);

    if (els.entradaForm) {
      els.entradaForm.reset();
      clearFormErrors(els.entradaForm);
    }
    if (els.entradaSuccessBanner) {
      els.entradaSuccessBanner.hidden = true;
    }
    if (els.dispositivoForm) {
      els.dispositivoForm.reset();
      clearFormErrors(els.dispositivoForm);
    }
  }

  function showLoginScreen() {
    resetAppState();
    els.appView.hidden = true;
    els.loginView.hidden = false;
    clearFormErrors(els.loginForm);
    if (els.loginEmail) {
      els.loginEmail.focus();
    }
  }

  function handleSessionExpired(message) {
    const wasLoggedIn = Boolean(state.user) || !els.appView.hidden;
    showLoginScreen();
    if (wasLoggedIn) {
      showToast(message || 'Sua sessão expirou. Faça login novamente.', 'warning', 'Sessão expirada');
    }
  }

  function handleLogout() {
    API.clearSession();
    showLoginScreen();
    showToast('Você saiu do sistema com segurança.', 'info', 'Sessão encerrada');
  }

  function renderUserProfile() {
    const user = state.user;
    if (!user) {
      return;
    }

    const displayName = user.displayName || user.email || 'Usuário';
    if (els.sidebarUserName) {
      els.sidebarUserName.textContent = displayName;
      els.sidebarUserName.title = displayName;
    }
    if (els.sidebarUserAvatar) {
      els.sidebarUserAvatar.textContent = getInitials(displayName);
    }
    if (els.sidebarUserRole) {
      if (user.roleLabel) {
        els.sidebarUserRole.textContent = user.roleLabel;
        els.sidebarUserRole.hidden = false;
      } else {
        els.sidebarUserRole.textContent = '';
        els.sidebarUserRole.hidden = true;
      }
    }
  }

  async function hydrateUserProfile(usuarioId) {
    if (usuarioId === null || usuarioId === undefined || usuarioId === '') {
      return;
    }

    try {
      const profile = await API.obterUsuario(usuarioId);
      if (!state.user || String(state.user.usuarioId) !== String(usuarioId)) {
        return;
      }

      if (profile && typeof profile === 'object') {
        const apiName = profile.nomeCompleto || profile.nome || '';
        if (apiName && String(apiName).trim()) {
          state.user.displayName = String(apiName).trim();
        }
        const apiRole = API.extractRoleFromSource(profile);
        if (apiRole) {
          state.user.roleLabel = apiRole;
        }
        const apiEmpresaId = API.extractEmpresaIdFromSource(profile);
        const hasSessionEmpresaId =
          state.user.empresaId !== null &&
          state.user.empresaId !== undefined &&
          String(state.user.empresaId).trim() !== '';
        if (
          !hasSessionEmpresaId &&
          apiEmpresaId !== null &&
          apiEmpresaId !== undefined &&
          String(apiEmpresaId).trim() !== ''
        ) {
          state.user.empresaId = apiEmpresaId;
        }
        renderUserProfile();
      }
    } catch (err) {
      if (err && err.isUnauthorized) {
        return;
      }
      console.warn('[Fafnir] Não foi possível carregar GET /usuarios/' + usuarioId + '; usando dados do JWT:', err);
    }
  }

  function enterApp(user) {
    state.user = Object.assign({}, user);
    renderUserProfile();

    els.loginView.hidden = true;
    els.appView.hidden = false;

    state.wasMobileViewport = isMobileViewport();
    setSidebarOpen(!state.wasMobileViewport);

    switchSection('produtos');
    hydrateUserProfile(state.user.usuarioId);
  }

  async function handleLoginSubmit(event) {
    event.preventDefault();
    clearFormErrors(els.loginForm);

    const email = els.loginEmail.value.trim();
    const senha = els.loginSenha.value;
    let valid = true;

    if (!email) {
      setFieldError(els.loginEmail, els.loginEmailError, 'Informe seu e-mail.');
      valid = false;
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFieldError(els.loginEmail, els.loginEmailError, 'Informe um endereço de e-mail válido.');
      valid = false;
    }

    if (!senha) {
      setFieldError(els.loginSenha, els.loginSenhaError, 'Informe sua senha.');
      valid = false;
    }

    if (!valid) {
      return;
    }

    setButtonLoading(els.loginSubmitBtn, true, 'Entrando...');
    try {
      const result = await API.login(email, senha);
      if (!result || !result.user) {
        throw new Error('Não foi possível validar os dados da sessão.');
      }
      els.loginForm.reset();
      resetPasswordVisibility();
      enterApp(result.user);
      showToast('Bem-vindo(a), ' + result.user.displayName + '!', 'success', 'Login realizado');
    } catch (err) {
      let toastMessage = 'Falha ao autenticar. Tente novamente.';

      if (err && err.isNetworkError) {
        toastMessage =
          'Não foi possível conectar ao servidor (verifique CORS ou se a API no Render já iniciou)';
      } else if (err && (err.status === 401 || err.status === 403)) {
        toastMessage = 'E-mail ou senha incorretos.';
      } else if (err && err.message) {
        toastMessage = err.message;
      }

      if (!(err instanceof API.ApiError)) {
        console.error('[Fafnir Login] Erro inesperado no login:', {
          url: Config.API_BASE_URL.replace(/\/+$/, '') + '/login',
          status: err && err.status ? err.status : null,
          error: err,
        });
      }

      showToast(toastMessage, 'error', 'Falha no login');
    } finally {
      setButtonLoading(els.loginSubmitBtn, false);
    }
  }

  function resetPasswordVisibility() {
    els.loginSenha.type = 'password';
    els.togglePasswordBtn.setAttribute('aria-pressed', 'false');
    els.togglePasswordBtn.setAttribute('aria-label', 'Mostrar senha');
    const eye = els.togglePasswordBtn.querySelector('.icon-eye');
    const eyeOff = els.togglePasswordBtn.querySelector('.icon-eye-off');
    if (eye) eye.hidden = false;
    if (eyeOff) eyeOff.hidden = true;
  }

  function togglePasswordVisibility() {
    const isPassword = els.loginSenha.type === 'password';
    els.loginSenha.type = isPassword ? 'text' : 'password';
    els.togglePasswordBtn.setAttribute('aria-pressed', isPassword ? 'true' : 'false');
    els.togglePasswordBtn.setAttribute('aria-label', isPassword ? 'Ocultar senha' : 'Mostrar senha');
    const eye = els.togglePasswordBtn.querySelector('.icon-eye');
    const eyeOff = els.togglePasswordBtn.querySelector('.icon-eye-off');
    if (eye) eye.hidden = isPassword;
    if (eyeOff) eyeOff.hidden = !isPassword;
  }

  /* ==========================================================================
     Tema Claro / Escuro (Dark Mode com persistência em localStorage)
     ========================================================================== */

  function getSavedTheme() {
    try {
      const saved = global.localStorage.getItem(Config.STORAGE_KEYS.THEME);
      return saved === 'dark' ? 'dark' : 'light';
    } catch (_err) {
      return 'light';
    }
  }

  function applyTheme(theme, persist) {
    const isDark = theme === 'dark';
    state.theme = isDark ? 'dark' : 'light';

    if (isDark) {
      document.documentElement.setAttribute('data-theme', 'dark');
    } else {
      document.documentElement.removeAttribute('data-theme');
    }

    if (persist) {
      try {
        global.localStorage.setItem(Config.STORAGE_KEYS.THEME, state.theme);
      } catch (_err) {
        // Ignora caso localStorage esteja restrito
      }
    }

    if (els.themeToggleBtns) {
      const actionLabel = isDark ? 'Ativar modo claro' : 'Ativar modo escuro';
      const shortLabel = isDark ? 'Modo claro' : 'Modo escuro';

      els.themeToggleBtns.forEach(function (btn) {
        btn.setAttribute('aria-label', actionLabel);
        btn.setAttribute('title', actionLabel);
        btn.setAttribute('aria-pressed', isDark ? 'true' : 'false');

        const moonIcon = btn.querySelector('.icon-moon');
        const sunIcon = btn.querySelector('.icon-sun');
        const labelEl = btn.querySelector('.theme-toggle-label');
        if (moonIcon) moonIcon.hidden = isDark;
        if (sunIcon) sunIcon.hidden = !isDark;
        if (labelEl) labelEl.textContent = shortLabel;
      });
    }
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark', true);
  }

  /* ==========================================================================
     Navegação SPA & Menu Lateral Retrátil (Desktop e Mobile)
     ========================================================================== */

  function isMobileViewport() {
    return global.innerWidth <= MOBILE_BREAKPOINT;
  }

  function setSidebarOpen(isOpen) {
    const open = Boolean(isOpen);
    state.sidebarOpen = open;

    if (els.appView) {
      els.appView.classList.toggle('sidebar-open', open);
    }
    if (els.sidebar) {
      els.sidebar.setAttribute('aria-hidden', open ? 'false' : 'true');
    }
    if (els.menuToggleBtn) {
      els.menuToggleBtn.hidden = open;
      els.menuToggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (els.sidebarCloseBtn) {
      els.sidebarCloseBtn.hidden = !open;
    }
    if (els.sidebarBackdrop) {
      els.sidebarBackdrop.hidden = !(open && isMobileViewport());
    }
  }

  function handleViewportResize() {
    if (!els.appView || els.appView.hidden) {
      return;
    }
    const mobileNow = isMobileViewport();
    if (mobileNow !== state.wasMobileViewport) {
      state.wasMobileViewport = mobileNow;
      setSidebarOpen(!mobileNow);
    } else if (els.sidebarBackdrop) {
      els.sidebarBackdrop.hidden = !(state.sidebarOpen && mobileNow);
    }
  }

  function switchSection(sectionKey) {
    if (!SECTION_META[sectionKey]) {
      return;
    }

    state.activeSection = sectionKey;

    els.navItems.forEach(function (btn) {
      const isActive = btn.dataset.section === sectionKey;
      btn.classList.toggle('active', isActive);
      if (isActive) {
        btn.setAttribute('aria-current', 'page');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    if (els.sidebarBrandBtn) {
      const isEmpresaActive = sectionKey === 'empresa';
      els.sidebarBrandBtn.classList.toggle('active', isEmpresaActive);
      if (isEmpresaActive) {
        els.sidebarBrandBtn.setAttribute('aria-current', 'page');
      } else {
        els.sidebarBrandBtn.removeAttribute('aria-current');
      }
    }

    Object.keys(els.sections).forEach(function (key) {
      els.sections[key].hidden = key !== sectionKey;
    });

    els.pageTitle.textContent = SECTION_META[sectionKey].title;
    els.pageSubtitle.textContent = SECTION_META[sectionKey].subtitle;
    if (isMobileViewport()) {
      setSidebarOpen(false);
    }

    if (sectionKey === 'produtos') {
      loadProdutos();
    } else if (sectionKey === 'dispositivos') {
      loadDispositivos();
    } else if (sectionKey === 'entrada') {
      loadEntradaOptions();
    } else if (sectionKey === 'historico') {
      loadHistorico();
    } else if (sectionKey === 'empresa') {
      loadEmpresa();
    }
  }

  /* ==========================================================================
     SEÇÃO 1: PRODUTOS
     ========================================================================== */

  async function loadProdutos(triggerBtn) {
    if (triggerBtn) {
      setButtonLoading(triggerBtn, true, 'Atualizando...');
    } else if (state.produtos.length === 0) {
      els.produtosTbody.innerHTML = '<tr><td colspan="7" class="table-state">Carregando produtos...</td></tr>';
    }

    try {
      const list = await API.listarProdutos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE);
      state.produtos = sortByCriadoEmDesc(list);
      renderProdutosTable();
    } catch (err) {
      handleApiError(err, 'Não foi possível carregar os produtos.');
      if (state.produtos.length === 0) {
        els.produtosTbody.innerHTML = '<tr><td colspan="7" class="table-state">Não foi possível carregar os produtos.</td></tr>';
      }
    } finally {
      if (triggerBtn) {
        setButtonLoading(triggerBtn, false);
      }
    }
  }

  function renderProdutosTable() {
    const query = state.produtosSearch.trim().toLowerCase();
    const filtered = query
      ? state.produtos.filter(function (produto) {
          const nome = (produto.nome || '').toLowerCase();
          const marca = (produto.marca || '').toLowerCase();
          return nome.indexOf(query) !== -1 || marca.indexOf(query) !== -1;
        })
      : state.produtos;

    els.produtosCountBadge.textContent = String(filtered.length);

    if (filtered.length === 0) {
      const emptyMsg = query
        ? 'Nenhum produto encontrado para "' + escapeHtml(state.produtosSearch.trim()) + '".'
        : 'Nenhum produto cadastrado até o momento.';
      els.produtosTbody.innerHTML = '<tr><td colspan="7" class="table-state">' + emptyMsg + '</td></tr>';
      return;
    }

    const rowsHtml = filtered
      .map(function (produto) {
        const idStr = escapeHtml(produto.id);
        const nome = escapeHtml(produto.nome || '—');
        const marca = produto.marca ? escapeHtml(produto.marca) : '<span class="text-muted">—</span>';
        const peso = formatNumber(produto.peso);
        const unidade = produto.unidadeMedida
          ? '<span class="badge badge-unit">' + escapeHtml(produto.unidadeMedida) + '</span>'
          : '<span class="text-muted">—</span>';
        const criadoEm = formatDateTimeBR(produto.criadoEm);
        const atualizadoEm = formatDateTimeBR(produto.atualizadoEm);

        return (
          '<tr>' +
          '<td class="cell-strong">' + nome + '</td>' +
          '<td>' + marca + '</td>' +
          '<td class="text-right cell-num">' + peso + '</td>' +
          '<td>' + unidade + '</td>' +
          '<td class="cell-date">' + criadoEm + '</td>' +
          '<td class="cell-date">' + atualizadoEm + '</td>' +
          '<td class="text-right">' +
          '<div class="table-actions">' +
          '<button type="button" class="btn btn-ghost btn-xs" data-action="edit-produto" data-id="' + idStr + '">Editar</button>' +
          '<button type="button" class="btn btn-ghost-danger btn-xs" data-action="delete-produto" data-id="' + idStr + '">Excluir</button>' +
          '</div>' +
          '</td>' +
          '</tr>'
        );
      })
      .join('');

    els.produtosTbody.innerHTML = rowsHtml;
  }

  function startEditProduto(produtoId) {
    const produto = state.produtos.find(function (item) {
      return String(item.id) === String(produtoId);
    });
    if (!produto) {
      return;
    }

    state.editingProdutoId = produto.id;
    clearFormErrors(els.produtoForm);

    els.produtoId.value = String(produto.id);
    els.produtoNome.value = produto.nome || '';
    els.produtoMarca.value = produto.marca || '';
    els.produtoPeso.value = produto.peso !== undefined && produto.peso !== null ? String(produto.peso) : '';
    els.produtoUnidade.value = produto.unidadeMedida || '';

    els.produtoFormCard.classList.add('is-editing');
    els.produtoEditBadge.hidden = false;
    els.produtoFormTitle.textContent = 'Editar Produto';
    els.produtoFormDesc.textContent = 'Altere as informações do produto selecionado e salve as modificações.';
    delete els.produtoSubmitBtn.dataset.originalLabel;
    els.produtoSubmitBtn.querySelector('.btn-label').textContent = 'Salvar Alterações';
    els.produtoCancelEditBtn.hidden = false;

    els.produtoFormCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    els.produtoNome.focus();
  }

  function exitProdutoEditMode() {
    state.editingProdutoId = null;
    if (els.produtoForm) {
      els.produtoForm.reset();
      clearFormErrors(els.produtoForm);
    }
    if (els.produtoId) {
      els.produtoId.value = '';
    }
    if (els.produtoFormCard) {
      els.produtoFormCard.classList.remove('is-editing');
    }
    if (els.produtoEditBadge) {
      els.produtoEditBadge.hidden = true;
    }
    if (els.produtoFormTitle) {
      els.produtoFormTitle.textContent = 'Cadastrar Novo Produto';
    }
    if (els.produtoFormDesc) {
      els.produtoFormDesc.textContent = 'Informe os dados do item para disponibilizá-lo nos dispositivos.';
    }
    if (els.produtoSubmitBtn) {
      delete els.produtoSubmitBtn.dataset.originalLabel;
      const label = els.produtoSubmitBtn.querySelector('.btn-label');
      if (label) {
        label.textContent = 'Cadastrar Produto';
      }
    }
    if (els.produtoCancelEditBtn) {
      els.produtoCancelEditBtn.hidden = true;
    }
  }

  async function handleProdutoSubmit(event) {
    event.preventDefault();
    clearFormErrors(els.produtoForm);

    const nome = els.produtoNome.value.trim();
    const marca = els.produtoMarca.value.trim();
    const pesoRaw = els.produtoPeso.value.trim();
    const peso = Number(pesoRaw);
    const unidadeMedida = els.produtoUnidade.value;

    let valid = true;

    if (!nome) {
      setFieldError(els.produtoNome, els.produtoNomeError, 'Informe o nome do produto.');
      valid = false;
    }

    if (!pesoRaw || Number.isNaN(peso) || !Number.isFinite(peso) || peso <= 0) {
      setFieldError(els.produtoPeso, els.produtoPesoError, 'Informe um peso numérico maior que zero.');
      valid = false;
    }

    if (!unidadeMedida || Config.UNIDADES_MEDIDA.indexOf(unidadeMedida) === -1) {
      setFieldError(els.produtoUnidade, els.produtoUnidadeError, 'Selecione a unidade de medida.');
      valid = false;
    }

    if (!valid) {
      return;
    }

    if (!state.user || state.user.empresaId === null || state.user.empresaId === undefined) {
      showToast('Identificador da empresa (empresaId) não encontrado na sessão atual.', 'error');
      return;
    }

    const payload = {
      empresaId: state.user.empresaId,
      nome: nome,
      marca: marca,
      peso: peso,
      unidadeMedida: unidadeMedida,
    };

    const isEditing = state.editingProdutoId !== null;
    setButtonLoading(els.produtoSubmitBtn, true, isEditing ? 'Salvando...' : 'Cadastrando...');

    try {
      if (isEditing) {
        await API.atualizarProduto(state.editingProdutoId, payload);
        showToast('Produto "' + nome + '" atualizado com sucesso!', 'success');
      } else {
        await API.criarProduto(payload);
        showToast('Produto "' + nome + '" cadastrado com sucesso!', 'success');
      }

      setButtonLoading(els.produtoSubmitBtn, false);
      exitProdutoEditMode();
      await loadProdutos();
    } catch (err) {
      setButtonLoading(els.produtoSubmitBtn, false);
      handleApiError(err, isEditing ? 'Não foi possível atualizar o produto.' : 'Não foi possível cadastrar o produto.');
    }
  }

  function openDeleteProdutoModal(produtoId) {
    const produto = state.produtos.find(function (item) {
      return String(item.id) === String(produtoId);
    });
    if (!produto) {
      return;
    }

    state.pendingDeleteProduto = produto;
    els.confirmModalTitle.textContent = 'Excluir produto';
    els.confirmModalMessage.textContent =
      'Tem certeza que deseja excluir o produto "' + (produto.nome || produto.id) + '"? Esta ação não poderá ser desfeita.';
    els.confirmModal.hidden = false;
    els.confirmModalConfirm.focus();
  }

  function closeConfirmModal() {
    state.pendingDeleteProduto = null;
    if (els.confirmModal) {
      els.confirmModal.hidden = true;
    }
    if (els.confirmModalConfirm) {
      setButtonLoading(els.confirmModalConfirm, false);
    }
  }

  async function handleConfirmDeleteProduto() {
    const produto = state.pendingDeleteProduto;
    if (!produto) {
      return;
    }

    setButtonLoading(els.confirmModalConfirm, true, 'Excluindo...');
    try {
      await API.excluirProduto(produto.id);
      if (state.editingProdutoId !== null && String(state.editingProdutoId) === String(produto.id)) {
        exitProdutoEditMode();
      }
      closeConfirmModal();
      showToast('Produto "' + (produto.nome || '') + '" excluído com sucesso.', 'success');
      await loadProdutos();
    } catch (err) {
      setButtonLoading(els.confirmModalConfirm, false);
      handleApiError(err, 'Não foi possível excluir o produto.');
    }
  }

  /* ==========================================================================
     SEÇÃO 2: DISPOSITIVOS
     ========================================================================== */

  async function loadDispositivos(triggerBtn) {
    const requestId = ++dispositivosRequestSeq;

    if (triggerBtn) {
      setButtonLoading(triggerBtn, true, 'Atualizando...');
    } else if (state.dispositivos.length === 0) {
      els.dispositivosGrid.innerHTML = '<div class="empty-state">Carregando dispositivos...</div>';
    }

    try {
      const dispositivosPromise = API.listarDispositivos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE);
      const produtosPromise = API.listarProdutos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE).catch(function (prodErr) {
        if (prodErr && prodErr.isUnauthorized) {
          throw prodErr;
        }
        return null;
      });

      const results = await Promise.all([dispositivosPromise, produtosPromise]);
      if (requestId !== dispositivosRequestSeq) {
        return;
      }

      state.dispositivos = Array.isArray(results[0]) ? results[0] : [];
      if (Array.isArray(results[1])) {
        state.produtos = sortByCriadoEmDesc(results[1]);
      }
      renderDispositivosGrid();
    } catch (err) {
      if (requestId !== dispositivosRequestSeq) {
        return;
      }
      handleApiError(err, 'Não foi possível carregar os dispositivos.');
      if (state.dispositivos.length === 0) {
        els.dispositivosGrid.innerHTML = '<div class="empty-state">Não foi possível carregar os dispositivos.</div>';
      }
    } finally {
      if (triggerBtn) {
        setButtonLoading(triggerBtn, false);
      }
    }
  }

  function getDispositivoStatusBadge(status) {
    const normalized = String(status || 'INDISPONIVEL').toUpperCase();
    let badgeClass = 'badge-indisponivel';
    if (normalized === 'EXECUTANDO') {
      badgeClass = 'badge-executando';
    } else if (normalized === 'INTERROMPIDO') {
      badgeClass = 'badge-interrompido';
    }
    return (
      '<span class="badge ' + badgeClass + '">' +
      '<span class="badge-dot"></span>' +
      escapeHtml(normalized) +
      '</span>'
    );
  }

  function renderDispositivosGrid() {
    els.dispositivosCountBadge.textContent = String(state.dispositivos.length);

    if (state.dispositivos.length === 0) {
      els.dispositivosGrid.innerHTML = '<div class="empty-state">Nenhum dispositivo cadastrado até o momento.</div>';
      return;
    }

    const produtoMap = buildProdutoMap();

    const cardsHtml = state.dispositivos
      .map(function (dispositivo) {
        const identificador = escapeHtml(dispositivo.identificador || 'Sem identificador');
        const statusBadge = getDispositivoStatusBadge(dispositivo.status);
        const produtoNome = resolveProdutoNome(dispositivo, produtoMap);
        const qtdRaw =
          dispositivo.quantidadeAtual !== undefined && dispositivo.quantidadeAtual !== null
            ? dispositivo.quantidadeAtual
            : dispositivo.quantidade;
        const quantidadeAtual = formatInteger(qtdRaw);
        const pesoAtualRaw = dispositivo.peso ?? dispositivo.pesoAtual ?? 0;
        const pesoMaximoRaw = dispositivo.pesoMaximo ?? 0;

        const pesoAtualNum = parseDecimalValue(pesoAtualRaw, 0);
        const pesoMaximoNum = parseDecimalValue(pesoMaximoRaw, 0);

        const pesoAtualFmt = formatWeightKg(pesoAtualNum);
        const pesoMaximoFmt = formatWeightKg(pesoMaximoNum);

        let ratio = 0;
        if (pesoMaximoNum > 0) {
          ratio = (pesoAtualNum / pesoMaximoNum) * 100;
        }
        const barWidth = Math.max(0, Math.min(100, ratio));
        const barClass = ratio > 100 ? 'is-overload' : ratio >= 80 ? 'is-high' : '';
        const pctLabel = pesoMaximoNum > 0 ? Math.round(ratio) + '%' : '—';

        const produtoHtml = produtoNome
          ? '<span class="device-product-name">' + escapeHtml(produtoNome) + '</span>'
          : '<span class="device-product-empty">Nenhum produto vinculado</span>';

        return (
          '<article class="device-card">' +
          '<div class="device-card-header">' +
          '<div>' +
          '<span class="device-mac-label">Identificador (MAC)</span>' +
          '<div class="device-mac">' + identificador + '</div>' +
          '</div>' +
          statusBadge +
          '</div>' +
          '<div class="device-product-box">' +
          '<span class="device-product-label">Produto vinculado</span>' +
          produtoHtml +
          '</div>' +
          '<div class="device-metrics">' +
          '<div class="device-metric">' +
          '<span class="device-metric-label">Qtd. Atual</span>' +
          '<span class="device-metric-value">' + quantidadeAtual + '</span>' +
          '</div>' +
          '<div class="device-metric">' +
          '<span class="device-metric-label">Peso Atual</span>' +
          '<span class="device-metric-value">' + pesoAtualFmt + '</span>' +
          '</div>' +
          '<div class="device-metric">' +
          '<span class="device-metric-label">Peso Máximo</span>' +
          '<span class="device-metric-value">' + pesoMaximoFmt + '</span>' +
          '</div>' +
          '</div>' +
          '<div class="capacity-wrap">' +
          '<div class="capacity-header">' +
          '<span>Ocupação da capacidade</span>' +
          '<span>' + pctLabel + '</span>' +
          '</div>' +
          '<div class="capacity-bar">' +
          '<div class="capacity-fill ' + barClass + '" style="width: ' + barWidth.toFixed(1) + '%"></div>' +
          '</div>' +
          '</div>' +
          '</article>'
        );
      })
      .join('');

    els.dispositivosGrid.innerHTML = cardsHtml;
  }

  async function handleDispositivoSubmit(event) {
    event.preventDefault();
    clearFormErrors(els.dispositivoForm);

    const identificador = els.dispositivoIdentificador.value.trim();
    const pesoMaximoRaw = els.dispositivoPesoMaximo.value.trim();
    const pesoMaximo = Number(pesoMaximoRaw);
    const status = els.dispositivoStatus.value;

    let valid = true;

    if (!identificador) {
      setFieldError(
        els.dispositivoIdentificador,
        els.dispositivoIdentificadorError,
        'Informe o identificador (MAC) do dispositivo.'
      );
      valid = false;
    }

    if (!pesoMaximoRaw || Number.isNaN(pesoMaximo) || !Number.isFinite(pesoMaximo) || pesoMaximo <= 0) {
      setFieldError(
        els.dispositivoPesoMaximo,
        els.dispositivoPesoMaximoError,
        'Informe um peso máximo maior que zero.'
      );
      valid = false;
    }

    if (!status || Config.DISPOSITIVO_STATUS.indexOf(status) === -1) {
      setFieldError(els.dispositivoStatus, els.dispositivoStatusError, 'Selecione o status do dispositivo.');
      valid = false;
    }

    if (!valid) {
      return;
    }

    if (!state.user || state.user.empresaId === null || state.user.empresaId === undefined) {
      showToast('Identificador da empresa (empresaId) não encontrado na sessão atual.', 'error');
      return;
    }

    const payload = {
      empresaId: state.user.empresaId,
      identificador: identificador,
      pesoMaximo: pesoMaximo,
      status: status,
    };

    setButtonLoading(els.dispositivoSubmitBtn, true, 'Cadastrando...');
    try {
      await API.criarDispositivo(payload);
      els.dispositivoForm.reset();
      showToast('Dispositivo "' + identificador + '" cadastrado com sucesso!', 'success');
      await loadDispositivos();
    } catch (err) {
      handleApiError(err, 'Não foi possível cadastrar o dispositivo.');
    } finally {
      setButtonLoading(els.dispositivoSubmitBtn, false);
    }
  }

  /* ==========================================================================
     SEÇÃO 3: NOVA ENTRADA DE ESTOQUE (FLUXO IoT)
     ========================================================================== */

  async function loadEntradaOptions(triggerBtn) {
    if (triggerBtn) {
      setButtonLoading(triggerBtn, true, 'Carregando...');
    }

    const prevProduto = els.entradaProduto.value;
    const prevDispositivo = els.entradaDispositivo.value;

    try {
      const results = await Promise.all([
        API.listarProdutos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE),
        API.listarDispositivos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE),
      ]);
      state.produtos = sortByCriadoEmDesc(results[0]);
      state.dispositivos = results[1];
      populateEntradaSelects(prevProduto, prevDispositivo);
    } catch (err) {
      handleApiError(err, 'Não foi possível carregar produtos e dispositivos.');
    } finally {
      if (triggerBtn) {
        setButtonLoading(triggerBtn, false);
      }
    }
  }

  function populateEntradaSelects(selectedProdutoId, selectedDispositivoId) {
    // Select de Produtos
    if (state.produtos.length === 0) {
      els.entradaProduto.innerHTML = '<option value="">Nenhum produto cadastrado</option>';
    } else {
      const prodOptions = ['<option value="">Selecione um produto...</option>'];
      state.produtos.forEach(function (produto) {
        const parts = [produto.nome || 'Sem nome'];
        if (produto.marca) {
          parts.push('(' + produto.marca + ')');
        }
        if (produto.peso !== undefined && produto.peso !== null && produto.unidadeMedida) {
          parts.push('— ' + formatNumber(produto.peso) + ' ' + produto.unidadeMedida);
        }
        prodOptions.push(
          '<option value="' + escapeHtml(produto.id) + '">' + escapeHtml(parts.join(' ')) + '</option>'
        );
      });
      els.entradaProduto.innerHTML = prodOptions.join('');
    }

    // Select de Dispositivos (mostrando identificador e status)
    if (state.dispositivos.length === 0) {
      els.entradaDispositivo.innerHTML = '<option value="">Nenhum dispositivo cadastrado</option>';
    } else {
      const dispOptions = ['<option value="">Selecione um dispositivo...</option>'];
      state.dispositivos.forEach(function (dispositivo) {
        const label =
          (dispositivo.identificador || 'Sem identificador') +
          ' — ' +
          String(dispositivo.status || 'INDISPONIVEL').toUpperCase();
        dispOptions.push(
          '<option value="' + escapeHtml(dispositivo.id) + '">' + escapeHtml(label) + '</option>'
        );
      });
      els.entradaDispositivo.innerHTML = dispOptions.join('');
    }

    if (selectedProdutoId) {
      els.entradaProduto.value = selectedProdutoId;
    }
    if (selectedDispositivoId) {
      els.entradaDispositivo.value = selectedDispositivoId;
    }
  }

  async function handleEntradaSubmit(event) {
    event.preventDefault();
    clearFormErrors(els.entradaForm);
    els.entradaSuccessBanner.hidden = true;

    const produtoVal = els.entradaProduto.value;
    const dispositivoVal = els.entradaDispositivo.value;
    const quantidadeRaw = els.entradaQuantidade.value.trim();
    const quantidade = Number(quantidadeRaw);
    const notaFiscal = els.entradaNotaFiscal.value.trim();
    const observacao = els.entradaObservacao.value.trim();

    let valid = true;

    if (!produtoVal) {
      setFieldError(els.entradaProduto, els.entradaProdutoError, 'Selecione um produto.');
      valid = false;
    }

    if (!dispositivoVal) {
      setFieldError(els.entradaDispositivo, els.entradaDispositivoError, 'Selecione um dispositivo.');
      valid = false;
    }

    if (!quantidadeRaw || !/^\d+$/.test(quantidadeRaw) || !Number.isInteger(quantidade) || quantidade <= 0) {
      setFieldError(
        els.entradaQuantidade,
        els.entradaQuantidadeError,
        'Informe uma quantidade inteira maior que zero.'
      );
      valid = false;
    }

    if (!valid) {
      return;
    }

    if (!state.user || state.user.empresaId === null || state.user.usuarioId === null) {
      showToast('Dados de empresa ou usuário ausentes no token de autenticação.', 'error');
      return;
    }

    const selectedProduto = state.produtos.find(function (p) {
      return String(p.id) === String(produtoVal);
    });
    const selectedDispositivo = state.dispositivos.find(function (d) {
      return String(d.id) === String(dispositivoVal);
    });

    // REGRA CRÍTICA DO FLUXO IoT:
    // pesoUnitario e pesoTotal DEVEM ser enviados estritamente como null para que o ESP32
    // reconheça o lançamento pendente, realize a pesagem na base física e finalize via PUT.
    const payload = {
      empresaId: state.user.empresaId,
      produtoId: selectedProduto ? selectedProduto.id : produtoVal,
      dispositivoId: selectedDispositivo ? selectedDispositivo.id : dispositivoVal,
      usuarioId: state.user.usuarioId,
      tipo: 'ENTRADA',
      quantidade: quantidade,
      notaFiscal: notaFiscal,
      pesoUnitario: null,
      pesoTotal: null,
      observacao: observacao,
    };

    setButtonLoading(els.entradaSubmitBtn, true, 'Registrando...');
    try {
      await API.criarLancamento(payload);
      els.entradaForm.reset();
      clearFormErrors(els.entradaForm);
      els.entradaSuccessBanner.hidden = false;
      showToast(
        'Entrada registrada! Posicione os itens no dispositivo para concluir a pesagem.',
        'success',
        'Entrada registrada',
        7000
      );
    } catch (err) {
      handleApiError(err, 'Não foi possível registrar a entrada de estoque.');
    } finally {
      setButtonLoading(els.entradaSubmitBtn, false);
    }
  }

  /* ==========================================================================
     SEÇÃO 4: HISTÓRICO DE MOVIMENTAÇÕES
     ========================================================================== */

  async function loadHistorico(triggerBtn) {
    if (triggerBtn) {
      setButtonLoading(triggerBtn, true, 'Atualizando...');
    } else if (state.lancamentos.length === 0) {
      els.historicoTbody.innerHTML = '<tr><td colspan="8" class="table-state">Carregando movimentações...</td></tr>';
    }

    try {
      const results = await Promise.all([
        API.listarLancamentos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE),
        API.listarProdutos(Config.DEFAULT_PAGE, Config.DEFAULT_PAGE_SIZE),
      ]);
      state.lancamentos = sortByCriadoEmDesc(results[0]);
      state.produtos = sortByCriadoEmDesc(results[1]);
      renderHistoricoStats();
      renderHistoricoTable();
    } catch (err) {
      handleApiError(err, 'Não foi possível carregar o histórico de movimentações.');
      if (state.lancamentos.length === 0) {
        els.historicoTbody.innerHTML = '<tr><td colspan="8" class="table-state">Não foi possível carregar as movimentações.</td></tr>';
      }
    } finally {
      if (triggerBtn) {
        setButtonLoading(triggerBtn, false);
      }
    }
  }

  function renderHistoricoStats() {
    let total = state.lancamentos.length;
    let entradas = 0;
    let saidas = 0;
    let pendentes = 0;

    state.lancamentos.forEach(function (item) {
      const tipo = String(item.tipo || '').toUpperCase();
      if (tipo === 'ENTRADA') {
        entradas += 1;
      } else if (tipo === 'SAIDA') {
        saidas += 1;
      }
      if (
        (item.pesoUnitario === null || item.pesoUnitario === undefined) &&
        (item.pesoTotal === null || item.pesoTotal === undefined)
      ) {
        pendentes += 1;
      }
    });

    els.statTotal.textContent = formatInteger(total);
    els.statEntradas.textContent = formatInteger(entradas);
    els.statSaidas.textContent = formatInteger(saidas);
    els.statPendentes.textContent = formatInteger(pendentes);
  }

  function getTipoBadge(tipo) {
    const normalized = String(tipo || '').toUpperCase();
    if (normalized === 'ENTRADA') {
      return '<span class="badge badge-entrada">ENTRADA</span>';
    }
    if (normalized === 'SAIDA') {
      return '<span class="badge badge-saida">SAÍDA</span>';
    }
    if (normalized === 'AJUSTE') {
      return '<span class="badge badge-ajuste">AJUSTE</span>';
    }
    return '<span class="badge badge-unit">' + escapeHtml(normalized || '—') + '</span>';
  }

  function setHistoricoFilter(filterValue) {
    state.historicoFilter = filterValue;
    els.filterPills.forEach(function (pill) {
      pill.classList.toggle('active', pill.dataset.filter === filterValue);
    });
    renderHistoricoTable();
  }

  function renderHistoricoTable() {
    const filter = state.historicoFilter;
    const filtered =
      filter === 'TODOS'
        ? state.lancamentos
        : state.lancamentos.filter(function (item) {
            return String(item.tipo || '').toUpperCase() === filter;
          });

    els.historicoCountBadge.textContent = String(filtered.length);

    if (filtered.length === 0) {
      const emptyMsg =
        filter === 'TODOS'
          ? 'Nenhuma movimentação registrada até o momento.'
          : 'Nenhuma movimentação do tipo selecionado encontrada.';
      els.historicoTbody.innerHTML = '<tr><td colspan="8" class="table-state">' + emptyMsg + '</td></tr>';
      return;
    }

    const produtoMap = buildProdutoMap();

    const rowsHtml = filtered
      .map(function (lanc) {
        const produtoNome = resolveProdutoNome(lanc, produtoMap);
        const produtoDisplay = produtoNome
          ? escapeHtml(produtoNome)
          : lanc.produtoId
            ? '<span class="text-muted font-mono">' + escapeHtml(lanc.produtoId) + '</span>'
            : '<span class="text-muted">—</span>';

        const tipoBadge = getTipoBadge(lanc.tipo);
        const quantidade = formatInteger(lanc.quantidade);
        const notaFiscal = lanc.notaFiscal
          ? escapeHtml(lanc.notaFiscal)
          : '<span class="text-muted">—</span>';

        const aguardandoPesagem =
          (lanc.pesoUnitario === null || lanc.pesoUnitario === undefined) &&
          (lanc.pesoTotal === null || lanc.pesoTotal === undefined);

        const pesosHtml = aguardandoPesagem
          ? '<td colspan="2" class="cell-pending">' +
            '<span class="badge badge-pending"><span class="badge-dot"></span>Aguardando pesagem</span>' +
            '</td>'
          : '<td class="text-right cell-num">' +
            formatNumber(lanc.pesoUnitario) +
            '</td>' +
            '<td class="text-right cell-num">' +
            formatNumber(lanc.pesoTotal) +
            '</td>';

        const observacao = lanc.observacao
          ? '<span title="' + escapeHtml(lanc.observacao) + '">' + escapeHtml(lanc.observacao) + '</span>'
          : '<span class="text-muted">—</span>';

        const dataHora = formatDateTimeBR(lanc.criadoEm || lanc.dataCriacao || lanc.createdAt);

        return (
          '<tr>' +
          '<td class="cell-strong">' + produtoDisplay + '</td>' +
          '<td>' + tipoBadge + '</td>' +
          '<td class="text-right cell-num">' + quantidade + '</td>' +
          '<td>' + notaFiscal + '</td>' +
          pesosHtml +
          '<td class="cell-obs">' + observacao + '</td>' +
          '<td class="cell-date">' + dataHora + '</td>' +
          '</tr>'
        );
      })
      .join('');

    els.historicoTbody.innerHTML = rowsHtml;
  }

  /* ==========================================================================
     SEÇÃO 5: DADOS DA EMPRESA (SOMENTE VISUALIZAÇÃO)
     ========================================================================== */

  const EMPRESA_FIELD_LABELS = Object.freeze({
    id: 'ID da Empresa',
    razaoSocial: 'Razão Social',
    nomeFantasia: 'Nome Fantasia',
    nome: 'Nome',
    documento: 'Documento',
    cnpj: 'CNPJ',
    cpf: 'CPF',
    cpfCnpj: 'CPF / CNPJ',
    inscricaoEstadual: 'Inscrição Estadual',
    ie: 'Inscrição Estadual',
    inscricaoMunicipal: 'Inscrição Municipal',
    im: 'Inscrição Municipal',
    cnae: 'CNAE',
    regimeTributario: 'Regime Tributário',
    porte: 'Porte',
    naturezaJuridica: 'Natureza Jurídica',
    segmento: 'Segmento',
    ramoAtividade: 'Ramo de Atividade',
    descricao: 'Descrição',
    observacao: 'Observação',
    observacoes: 'Observações',
    email: 'E-mail',
    telefone: 'Telefone',
    celular: 'Celular',
    whatsapp: 'WhatsApp',
    site: 'Site',
    website: 'Site',
    responsavel: 'Responsável',
    contato: 'Contato',
    status: 'Status',
    situacao: 'Situação',
    ativo: 'Ativo',
    ativa: 'Ativa',
    criadoEm: 'Criado em',
    dataCriacao: 'Criado em',
    createdAt: 'Criado em',
    atualizadoEm: 'Atualizado em',
    dataAtualizacao: 'Atualizado em',
    updatedAt: 'Atualizado em',
    excluidoEm: 'Excluído em',
    deletadoEm: 'Excluído em',
    deletedAt: 'Excluído em',
    dataAbertura: 'Data de Abertura',
    dataFundacao: 'Data de Fundação',
    endereco: 'Endereço',
    cep: 'CEP',
    logradouro: 'Logradouro',
    rua: 'Rua',
    numero: 'Número',
    complemento: 'Complemento',
    bairro: 'Bairro',
    cidade: 'Cidade',
    municipio: 'Município',
    estado: 'Estado',
    uf: 'UF',
    pais: 'País',
    referencia: 'Ponto de Referência',
    pontoReferencia: 'Ponto de Referência',
    codigoIbge: 'Código IBGE',
  });

  const EMPRESA_CADASTRAIS_KEYS = [
    'razaoSocial',
    'nomeFantasia',
    'nome',
    'documento',
    'cnpj',
    'cpf',
    'cpfCnpj',
    'inscricaoEstadual',
    'ie',
    'inscricaoMunicipal',
    'im',
    'status',
    'situacao',
    'ativo',
    'ativa',
    'segmento',
    'ramoAtividade',
    'cnae',
    'porte',
    'regimeTributario',
    'naturezaJuridica',
    'descricao',
    'observacao',
    'observacoes',
    'id',
  ];

  const EMPRESA_CONTATO_KEYS = [
    'email',
    'telefone',
    'celular',
    'whatsapp',
    'site',
    'website',
    'responsavel',
    'contato',
  ];

  const EMPRESA_ENDERECO_KEYS = [
    'cep',
    'logradouro',
    'rua',
    'numero',
    'complemento',
    'bairro',
    'cidade',
    'municipio',
    'estado',
    'uf',
    'pais',
    'referencia',
    'pontoReferencia',
    'codigoIbge',
  ];

  const EMPRESA_AUDITORIA_KEYS = [
    'criadoEm',
    'dataCriacao',
    'createdAt',
    'atualizadoEm',
    'dataAtualizacao',
    'updatedAt',
    'excluidoEm',
    'deletadoEm',
    'deletedAt',
    'dataAbertura',
    'dataFundacao',
  ];

  const EMPRESA_DATE_KEYS = new Set(EMPRESA_AUDITORIA_KEYS);

  const EMPRESA_ACRONYMS = Object.freeze({
    id: 'ID',
    cnpj: 'CNPJ',
    cpf: 'CPF',
    cep: 'CEP',
    uf: 'UF',
    ie: 'IE',
    im: 'IM',
    cnae: 'CNAE',
    ibge: 'IBGE',
    url: 'URL',
    api: 'API',
    iot: 'IoT',
    mac: 'MAC',
    sku: 'SKU',
  });

  const EMPRESA_LOWER_WORDS = Object.freeze({
    de: true,
    da: true,
    do: true,
    das: true,
    dos: true,
    em: true,
    e: true,
    ou: true,
    para: true,
    com: true,
    por: true,
  });

  function humanizeFieldKey(key, isRoot) {
    const rawKey = String(key || '').trim();
    if (!rawKey) {
      return 'Campo';
    }
    if (rawKey === 'id' && !isRoot) {
      return 'ID';
    }
    if (Object.prototype.hasOwnProperty.call(EMPRESA_FIELD_LABELS, rawKey)) {
      return EMPRESA_FIELD_LABELS[rawKey];
    }

    const spaced = rawKey
      .replace(/[_-]+/g, ' ')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
      .replace(/\s+/g, ' ')
      .trim();

    return spaced
      .split(' ')
      .map(function (word, idx) {
        const lower = word.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(EMPRESA_ACRONYMS, lower)) {
          return EMPRESA_ACRONYMS[lower];
        }
        if (idx > 0 && EMPRESA_LOWER_WORDS[lower]) {
          return lower;
        }
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      })
      .join(' ');
  }

  function getEmpresaStatusBadgeHtml(key, value) {
    if (key === 'ativo' || key === 'ativa') {
      const isTruthy = value === true || String(value).trim().toLowerCase() === 'true';
      const isFalsy = value === false || String(value).trim().toLowerCase() === 'false';
      if (isTruthy) {
        return '<span class="badge badge-success"><span class="badge-dot"></span>Ativo</span>';
      }
      if (isFalsy) {
        return '<span class="badge badge-danger"><span class="badge-dot"></span>Inativo</span>';
      }
      return '';
    }

    if (key === 'status' || key === 'situacao') {
      const raw = String(value || '').trim();
      if (!raw) {
        return '';
      }
      const upper = raw.toUpperCase();
      if (
        upper === 'ATIVO' ||
        upper === 'ATIVA' ||
        upper === 'ACTIVE' ||
        upper === 'REGULAR' ||
        upper === 'HABILITADO' ||
        upper === 'HABILITADA'
      ) {
        return '<span class="badge badge-success"><span class="badge-dot"></span>' + escapeHtml(raw) + '</span>';
      }
      if (
        upper === 'INATIVO' ||
        upper === 'INATIVA' ||
        upper === 'INACTIVE' ||
        upper === 'BLOQUEADO' ||
        upper === 'BLOQUEADA' ||
        upper === 'CANCELADO' ||
        upper === 'CANCELADA' ||
        upper === 'SUSPENSO' ||
        upper === 'SUSPENSA'
      ) {
        return '<span class="badge badge-danger"><span class="badge-dot"></span>' + escapeHtml(raw) + '</span>';
      }
      if (upper === 'PENDENTE' || upper === 'PENDING' || upper === 'EM_ANALISE' || upper === 'EM ANÁLISE') {
        return '<span class="badge badge-amber"><span class="badge-dot"></span>' + escapeHtml(raw) + '</span>';
      }
    }

    return '';
  }

  function formatEmpresaPrimitiveText(key, value) {
    if (value === null || value === undefined) {
      return { text: '—', isEmpty: true, isMono: false, isTabular: false };
    }

    if (typeof value === 'string' && value.trim() === '') {
      return { text: '—', isEmpty: true, isMono: false, isTabular: false };
    }

    const lowerKey = String(key || '').toLowerCase();

    if (
      lowerKey === 'documento' ||
      lowerKey === 'cnpj' ||
      lowerKey === 'cpf' ||
      lowerKey === 'cpfcnpj' ||
      lowerKey === 'cpf_cnpj' ||
      lowerKey.indexOf('cnpj') !== -1 ||
      lowerKey.indexOf('cpf') !== -1
    ) {
      const formattedDoc = formatDocumento(value);
      return { text: formattedDoc, isEmpty: formattedDoc === '—', isMono: false, isTabular: true };
    }

    if (lowerKey === 'cep' || lowerKey.indexOf('cep') !== -1) {
      const formattedCep = formatCep(value);
      return { text: formattedCep, isEmpty: formattedCep === '—', isMono: false, isTabular: true };
    }

    if (
      lowerKey === 'telefone' ||
      lowerKey === 'celular' ||
      lowerKey === 'whatsapp' ||
      lowerKey === 'fone' ||
      lowerKey === 'phone' ||
      lowerKey.indexOf('telefone') !== -1 ||
      lowerKey.indexOf('celular') !== -1 ||
      lowerKey.indexOf('whatsapp') !== -1
    ) {
      const formattedPhone = formatPhoneBR(value);
      return { text: formattedPhone, isEmpty: formattedPhone === '—', isMono: false, isTabular: true };
    }

    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      return { text: formatDateOnlyBR(value), isEmpty: false, isMono: false, isTabular: true };
    }

    const looksLikeDateKey =
      EMPRESA_DATE_KEYS.has(key) ||
      /(Em|At|Date)$/i.test(String(key || '')) ||
      /^data[A-Z_]/.test(String(key || ''));

    if (isIsoDateTimeString(value) || (looksLikeDateKey && parseUtcDate(value))) {
      const formattedDate = formatDateTimeBR(value);
      if (formattedDate !== '—') {
        return { text: formattedDate, isEmpty: false, isMono: false, isTabular: true };
      }
    }

    if (typeof value === 'boolean') {
      return { text: value ? 'Sim' : 'Não', isEmpty: false, isMono: false, isTabular: false };
    }

    if (lowerKey === 'id' || lowerKey.endsWith('id') || lowerKey.indexOf('uuid') !== -1) {
      return { text: String(value).trim(), isEmpty: false, isMono: true, isTabular: false };
    }

    if (
      lowerKey === 'numero' ||
      lowerKey === 'inscricaoestadual' ||
      lowerKey === 'inscricaomunicipal' ||
      lowerKey === 'ie' ||
      lowerKey === 'im' ||
      lowerKey === 'cnae' ||
      lowerKey === 'codigoibge'
    ) {
      return { text: String(value).trim(), isEmpty: false, isMono: false, isTabular: true };
    }

    if (typeof value === 'number') {
      return { text: formatNumber(value), isEmpty: false, isMono: false, isTabular: true };
    }

    return { text: String(value).trim(), isEmpty: false, isMono: false, isTabular: false };
  }

  function formatEmpresaFieldValue(key, value) {
    if (value === null || value === undefined) {
      return { html: '—', isEmpty: true, isMono: false, isTabular: false, isWide: false };
    }

    if (typeof value === 'string' && value.trim() === '') {
      return { html: '—', isEmpty: true, isMono: false, isTabular: false, isWide: false };
    }

    if (Array.isArray(value)) {
      if (value.length === 0) {
        return { html: '—', isEmpty: true, isMono: false, isTabular: false, isWide: false };
      }

      const allPrimitive = value.every(function (entry) {
        return entry === null || entry === undefined || (typeof entry !== 'object');
      });

      if (allPrimitive) {
        const chipsHtml = value
          .map(function (entry) {
            const fmt = formatEmpresaPrimitiveText(key, entry);
            return '<span class="company-chip">' + escapeHtml(fmt.text) + '</span>';
          })
          .join('');
        return {
          html: '<div class="company-chips">' + chipsHtml + '</div>',
          isEmpty: false,
          isMono: false,
          isTabular: false,
          isWide: value.length > 2,
        };
      }

      const listHtml = value
        .map(function (entry) {
          if (!isPlainObject(entry)) {
            return '<div class="company-nested-item">' + escapeHtml(String(entry)) + '</div>';
          }
          const subPairs = Object.keys(entry)
            .map(function (subKey) {
              const subFmt = formatEmpresaPrimitiveText(subKey, entry[subKey]);
              return (
                '<span class="company-nested-kv">' +
                '<span class="company-nested-k">' +
                escapeHtml(humanizeFieldKey(subKey, false)) +
                ':</span> ' +
                escapeHtml(subFmt.text) +
                '</span>'
              );
            })
            .join(' &middot; ');
          return '<div class="company-nested-item">' + (subPairs || '—') + '</div>';
        })
        .join('');

      return {
        html: '<div class="company-nested-list">' + listHtml + '</div>',
        isEmpty: false,
        isMono: false,
        isTabular: false,
        isWide: true,
      };
    }

    if (isPlainObject(value)) {
      const keys = Object.keys(value);
      if (keys.length === 0) {
        return { html: '—', isEmpty: true, isMono: false, isTabular: false, isWide: false };
      }
      const pairs = keys
        .map(function (subKey) {
          const subFmt = formatEmpresaPrimitiveText(subKey, value[subKey]);
          return (
            '<div class="company-nested-item">' +
            '<span class="company-nested-k">' +
            escapeHtml(humanizeFieldKey(subKey, false)) +
            ':</span> ' +
            escapeHtml(subFmt.text) +
            '</div>'
          );
        })
        .join('');
      return {
        html: '<div class="company-nested-list">' + pairs + '</div>',
        isEmpty: false,
        isMono: false,
        isTabular: false,
        isWide: true,
      };
    }

    const badgeHtml = getEmpresaStatusBadgeHtml(key, value);
    if (badgeHtml) {
      return { html: badgeHtml, isEmpty: false, isMono: false, isTabular: false, isWide: false };
    }

    const formatted = formatEmpresaPrimitiveText(key, value);
    const isWide =
      (formatted.isMono && formatted.text.length >= 28) ||
      (!formatted.isEmpty && formatted.text.length > 52);

    return {
      html: escapeHtml(formatted.text),
      isEmpty: formatted.isEmpty,
      isMono: formatted.isMono,
      isTabular: formatted.isTabular,
      isWide: isWide,
    };
  }

  function flattenNestedObjectItems(obj, prefixLabel, depth) {
    const level = depth || 0;
    const items = [];
    const keys = Object.keys(obj || {});

    keys.forEach(function (subKey) {
      const val = obj[subKey];
      const baseLabel = humanizeFieldKey(subKey, false);
      const fullLabel = prefixLabel ? prefixLabel + ' — ' + baseLabel : baseLabel;

      if (isPlainObject(val) && Object.keys(val).length > 0 && level < 3) {
        const nested = flattenNestedObjectItems(val, fullLabel, level + 1);
        nested.forEach(function (item) {
          items.push(item);
        });
      } else {
        items.push({
          key: subKey,
          label: fullLabel,
          value: val,
        });
      }
    });

    return items;
  }

  function getEmpresaSectionIconSvg(type) {
    if (type === 'contact') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"></path></svg>';
    }
    if (type === 'address') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>';
    }
    if (type === 'audit') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>';
    }
    if (type === 'extra') {
      return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>';
    }
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"></path><path d="M5 21V7l8-4v18"></path><path d="M19 21V11l-6-4"></path><path d="M9 9v.01"></path><path d="M9 12v.01"></path><path d="M9 15v.01"></path><path d="M9 18v.01"></path></svg>';
  }

  function renderEmpresaHero(empresa) {
    if (!els.empresaHeroName || !els.empresaHeroSubtitle || !els.empresaHeroStatus) {
      return;
    }

    if (!empresa || !isPlainObject(empresa)) {
      els.empresaHeroName.textContent = 'Dados da Empresa';
      els.empresaHeroSubtitle.textContent = 'Informações cadastrais da empresa vinculada à sua conta';
      els.empresaHeroStatus.innerHTML = '';
      els.empresaHeroStatus.hidden = true;
      return;
    }

    const titleCandidate =
      (empresa.nomeFantasia && String(empresa.nomeFantasia).trim()) ||
      (empresa.razaoSocial && String(empresa.razaoSocial).trim()) ||
      (empresa.nome && String(empresa.nome).trim()) ||
      'Dados da Empresa';

    els.empresaHeroName.textContent = titleCandidate;

    const subtitleParts = [];
    if (empresa.razaoSocial && String(empresa.razaoSocial).trim() && String(empresa.razaoSocial).trim() !== titleCandidate) {
      subtitleParts.push(String(empresa.razaoSocial).trim());
    }
    const heroDocEntry =
      empresa.documento !== undefined && empresa.documento !== null && String(empresa.documento).trim() !== ''
        ? { key: 'documento', value: empresa.documento }
        : empresa.cnpj !== undefined && empresa.cnpj !== null && String(empresa.cnpj).trim() !== ''
          ? { key: 'cnpj', value: empresa.cnpj }
          : empresa.cpf !== undefined && empresa.cpf !== null && String(empresa.cpf).trim() !== ''
            ? { key: 'cpf', value: empresa.cpf }
            : null;
    if (heroDocEntry) {
      const formattedHeroDoc = formatDocumento(heroDocEntry.value);
      if (formattedHeroDoc !== '—') {
        subtitleParts.push(getDocumentoLabel(heroDocEntry.key, heroDocEntry.value) + ' ' + formattedHeroDoc);
      }
    }

    els.empresaHeroSubtitle.textContent =
      subtitleParts.length > 0
        ? subtitleParts.join(' · ')
        : 'Informações cadastrais da empresa vinculada à sua conta';

    let heroBadgeHtml = '';
    if (Object.prototype.hasOwnProperty.call(empresa, 'status') && empresa.status !== null && empresa.status !== '') {
      heroBadgeHtml = getEmpresaStatusBadgeHtml('status', empresa.status);
    } else if (Object.prototype.hasOwnProperty.call(empresa, 'ativo') && empresa.ativo !== null && empresa.ativo !== undefined) {
      heroBadgeHtml = getEmpresaStatusBadgeHtml('ativo', empresa.ativo);
    } else if (Object.prototype.hasOwnProperty.call(empresa, 'ativa') && empresa.ativa !== null && empresa.ativa !== undefined) {
      heroBadgeHtml = getEmpresaStatusBadgeHtml('ativa', empresa.ativa);
    }

    if (heroBadgeHtml) {
      els.empresaHeroStatus.innerHTML = heroBadgeHtml;
      els.empresaHeroStatus.hidden = false;
    } else {
      els.empresaHeroStatus.innerHTML = '';
      els.empresaHeroStatus.hidden = true;
    }
  }

  function renderEmpresaSkeleton() {
    if (!els.empresaContent) {
      return;
    }

    function buildSkeletonCard(fieldCount) {
      const items = [];
      for (let i = 0; i < fieldCount; i += 1) {
        items.push(
          '<div class="company-field">' +
            '<span class="skeleton-bar skeleton-label"></span>' +
            '<span class="skeleton-bar skeleton-value"></span>' +
          '</div>'
        );
      }
      return (
        '<div class="card" aria-hidden="true">' +
          '<div class="card-header">' +
            '<span class="skeleton-bar skeleton-title"></span>' +
          '</div>' +
          '<div class="card-body">' +
            '<div class="company-fields-grid">' + items.join('') + '</div>' +
          '</div>' +
        '</div>'
      );
    }

    els.empresaContent.innerHTML =
      '<div role="status" aria-label="Carregando dados da empresa" class="company-content">' +
        buildSkeletonCard(6) +
        buildSkeletonCard(6) +
      '</div>';
  }

  function renderEmpresaForbidden() {
    if (!els.empresaContent) {
      return;
    }

    els.empresaContent.innerHTML =
      '<div class="card">' +
        '<div class="company-state-card" role="alert">' +
          '<div class="company-state-icon company-state-icon-amber" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>' +
              '<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>' +
            '</svg>' +
          '</div>' +
          '<h4 class="company-state-title">Acesso restrito</h4>' +
          '<p class="company-state-message">Seu perfil não tem permissão para visualizar os dados da empresa.</p>' +
        '</div>' +
      '</div>';
  }

  function renderEmpresaError(message) {
    if (!els.empresaContent) {
      return;
    }

    const displayMessage =
      message || 'Não foi possível conectar ao servidor para carregar os dados da empresa. Tente novamente em instantes.';

    els.empresaContent.innerHTML =
      '<div class="card">' +
        '<div class="company-state-card" role="alert">' +
          '<div class="company-state-icon company-state-icon-danger" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
              '<circle cx="12" cy="12" r="10"></circle>' +
              '<line x1="12" y1="8" x2="12" y2="12"></line>' +
              '<line x1="12" y1="16" x2="12.01" y2="16"></line>' +
            '</svg>' +
          '</div>' +
          '<h4 class="company-state-title">Não foi possível carregar os dados da empresa</h4>' +
          '<p class="company-state-message">' + escapeHtml(displayMessage) + '</p>' +
          '<div class="company-state-actions">' +
            '<button type="button" class="btn btn-primary btn-sm" data-action="retry-empresa">Tentar novamente</button>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function renderEmpresaCard(title, iconType, items) {
    const fieldsHtml = items
      .map(function (item) {
        const formatted = formatEmpresaFieldValue(item.key, item.value);
        const fieldClasses = ['company-field'];
        if (formatted.isWide) {
          fieldClasses.push('company-field-wide');
        }
        const valueClasses = ['company-field-value'];
        if (formatted.isEmpty) {
          valueClasses.push('is-empty');
        }
        if (formatted.isMono) {
          valueClasses.push('is-mono');
        }
        if (formatted.isTabular) {
          valueClasses.push('is-tabular');
        }

        return (
          '<div class="' + fieldClasses.join(' ') + '">' +
            '<span class="company-field-label">' + escapeHtml(item.label) + '</span>' +
            '<div class="' + valueClasses.join(' ') + '">' + formatted.html + '</div>' +
          '</div>'
        );
      })
      .join('');

    return (
      '<div class="card">' +
        '<div class="card-header">' +
          '<div class="company-card-title-group">' +
            '<div class="company-card-icon" aria-hidden="true">' + getEmpresaSectionIconSvg(iconType) + '</div>' +
            '<h3 class="card-title">' + escapeHtml(title) + '</h3>' +
          '</div>' +
        '</div>' +
        '<div class="card-body">' +
          '<div class="company-fields-grid">' + fieldsHtml + '</div>' +
        '</div>' +
      '</div>'
    );
  }

  function renderEmpresaData(empresa) {
    if (!els.empresaContent) {
      return;
    }

    if (!empresa || !isPlainObject(empresa) || Object.keys(empresa).length === 0) {
      els.empresaContent.innerHTML =
        '<div class="card">' +
          '<div class="empty-state">Nenhum dado cadastral foi retornado para esta empresa.</div>' +
        '</div>';
      return;
    }

    const processedKeys = new Set();
    const cards = [];

    // 1) Informações Cadastrais
    const cadastraisItems = [];
    EMPRESA_CADASTRAIS_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(empresa, key) && !isPlainObject(empresa[key])) {
        processedKeys.add(key);
        const label =
          key === 'documento' || key === 'cnpj' || key === 'cpf' || key === 'cpfCnpj'
            ? getDocumentoLabel(key, empresa[key])
            : humanizeFieldKey(key, true);
        cadastraisItems.push({
          key: key,
          label: label,
          value: empresa[key],
        });
      }
    });
    if (cadastraisItems.length > 0) {
      cards.push({ title: 'Informações Cadastrais', icon: 'company', items: cadastraisItems });
    }

    // 2) Contato
    const contatoItems = [];
    EMPRESA_CONTATO_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(empresa, key) && !isPlainObject(empresa[key])) {
        processedKeys.add(key);
        contatoItems.push({
          key: key,
          label: humanizeFieldKey(key, true),
          value: empresa[key],
        });
      }
    });
    if (contatoItems.length > 0) {
      cards.push({ title: 'Contato', icon: 'contact', items: contatoItems });
    }

    // 3) Endereço (propriedades diretas e/ou objeto aninhado `endereco`)
    const enderecoItems = [];
    const enderecoAddedKeys = new Set();

    if (Object.prototype.hasOwnProperty.call(empresa, 'endereco')) {
      processedKeys.add('endereco');
      const endVal = empresa.endereco;
      if (isPlainObject(endVal)) {
        const endKeys = Object.keys(endVal);
        if (endKeys.length === 0) {
          enderecoItems.push({
            key: 'endereco',
            label: 'Endereço',
            value: null,
          });
        } else {
          EMPRESA_ENDERECO_KEYS.forEach(function (subKey) {
            if (Object.prototype.hasOwnProperty.call(endVal, subKey)) {
              enderecoAddedKeys.add(subKey);
              if (isPlainObject(endVal[subKey]) && Object.keys(endVal[subKey]).length > 0) {
                flattenNestedObjectItems(endVal[subKey], humanizeFieldKey(subKey, false), 1).forEach(function (nestedItem) {
                  enderecoItems.push(nestedItem);
                });
              } else {
                enderecoItems.push({
                  key: subKey,
                  label: humanizeFieldKey(subKey, false),
                  value: endVal[subKey],
                });
              }
            }
          });
          endKeys.forEach(function (subKey) {
            if (!enderecoAddedKeys.has(subKey)) {
              enderecoAddedKeys.add(subKey);
              if (isPlainObject(endVal[subKey]) && Object.keys(endVal[subKey]).length > 0) {
                flattenNestedObjectItems(endVal[subKey], humanizeFieldKey(subKey, false), 1).forEach(function (nestedItem) {
                  enderecoItems.push(nestedItem);
                });
              } else {
                enderecoItems.push({
                  key: subKey,
                  label: humanizeFieldKey(subKey, false),
                  value: endVal[subKey],
                });
              }
            }
          });
        }
      } else {
        enderecoItems.push({
          key: 'endereco',
          label: 'Endereço',
          value: endVal,
        });
      }
    }

    EMPRESA_ENDERECO_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(empresa, key) && !isPlainObject(empresa[key])) {
        processedKeys.add(key);
        if (!enderecoAddedKeys.has(key)) {
          enderecoItems.push({
            key: key,
            label: humanizeFieldKey(key, true),
            value: empresa[key],
          });
        }
      }
    });

    if (enderecoItems.length > 0) {
      cards.push({ title: 'Endereço', icon: 'address', items: enderecoItems });
    }

    // 4) Registro e Auditoria
    const auditoriaItems = [];
    EMPRESA_AUDITORIA_KEYS.forEach(function (key) {
      if (Object.prototype.hasOwnProperty.call(empresa, key) && !isPlainObject(empresa[key])) {
        processedKeys.add(key);
        auditoriaItems.push({
          key: key,
          label: humanizeFieldKey(key, true),
          value: empresa[key],
        });
      }
    });
    if (auditoriaItems.length > 0) {
      cards.push({ title: 'Registro e Auditoria', icon: 'audit', items: auditoriaItems });
    }

    // 5) Campos extras retornados pela API (objetos aninhados e propriedades adicionais)
    const extraPrimitiveItems = [];
    const extraNestedCards = [];

    Object.keys(empresa).forEach(function (key) {
      if (processedKeys.has(key)) {
        return;
      }
      processedKeys.add(key);
      const val = empresa[key];
      if (isPlainObject(val) && Object.keys(val).length > 0) {
        const nestedItems = flattenNestedObjectItems(val, '', 0);
        if (nestedItems.length > 0) {
          extraNestedCards.push({
            title: humanizeFieldKey(key, true),
            icon: 'extra',
            items: nestedItems,
          });
        }
      } else {
        extraPrimitiveItems.push({
          key: key,
          label: humanizeFieldKey(key, true),
          value: val,
        });
      }
    });

    extraNestedCards.forEach(function (nestedCard) {
      cards.push(nestedCard);
    });

    if (extraPrimitiveItems.length > 0) {
      cards.push({
        title: 'Informações Adicionais',
        icon: 'extra',
        items: extraPrimitiveItems,
      });
    }

    els.empresaContent.innerHTML = cards
      .map(function (card) {
        return renderEmpresaCard(card.title, card.icon, card.items);
      })
      .join('');
  }

  async function loadEmpresa(triggerBtn) {
    const requestId = ++empresaRequestSeq;

    if (triggerBtn) {
      setButtonLoading(triggerBtn, true, 'Atualizando...');
    }

    if (!state.empresa) {
      renderEmpresaHero(null);
      renderEmpresaSkeleton();
    } else if (els.empresaContent) {
      els.empresaContent.classList.add('is-refreshing');
    }

    try {
      const knownEmpresaId = state.user ? state.user.empresaId : null;
      const result = await API.obterEmpresaDoUsuario(knownEmpresaId);

      if (requestId !== empresaRequestSeq) {
        return;
      }

      if (result && result.empresaId !== undefined && result.empresaId !== null && state.user) {
        state.user.empresaId = result.empresaId;
      }

      const empresa = result ? result.empresa : null;
      state.empresa = empresa;
      renderEmpresaHero(empresa);
      renderEmpresaData(empresa);
    } catch (err) {
      if (requestId !== empresaRequestSeq) {
        return;
      }
      if (err && err.isUnauthorized) {
        return;
      }

      if (err && err.status === 403) {
        state.empresa = null;
        renderEmpresaHero(null);
        renderEmpresaForbidden();
        if (triggerBtn) {
          showToast('Seu perfil não tem permissão para visualizar os dados da empresa.', 'warning', 'Acesso restrito');
        }
        return;
      }

      const errorMsg =
        err && err.isNetworkError
          ? 'Não foi possível conectar ao servidor para carregar os dados da empresa. Verifique sua conexão e tente novamente.'
          : (err && err.message) || 'Não foi possível carregar os dados da empresa.';

      if (!state.empresa) {
        renderEmpresaHero(null);
        renderEmpresaError(errorMsg);
      } else {
        showToast(errorMsg, 'error');
      }
    } finally {
      if (requestId === empresaRequestSeq && els.empresaContent) {
        els.empresaContent.classList.remove('is-refreshing');
      }
      if (triggerBtn) {
        setButtonLoading(triggerBtn, false);
      }
    }
  }

  /* ==========================================================================
     Inicialização e Bind de Eventos
     ========================================================================== */

  function cacheElements() {
    els.toastContainer = document.getElementById('toast-container');

    // Modal de confirmação
    els.confirmModal = document.getElementById('confirm-modal');
    els.confirmModalTitle = document.getElementById('confirm-modal-title');
    els.confirmModalMessage = document.getElementById('confirm-modal-message');
    els.confirmModalCancel = document.getElementById('confirm-modal-cancel');
    els.confirmModalConfirm = document.getElementById('confirm-modal-confirm');

    // Login
    els.loginView = document.getElementById('login-view');
    els.loginForm = document.getElementById('login-form');
    els.loginEmail = document.getElementById('login-email');
    els.loginEmailError = document.getElementById('login-email-error');
    els.loginSenha = document.getElementById('login-senha');
    els.loginSenhaError = document.getElementById('login-senha-error');
    els.togglePasswordBtn = document.getElementById('toggle-password-btn');
    els.loginSubmitBtn = document.getElementById('login-submit-btn');

    // Tema
    els.themeToggleBtns = Array.prototype.slice.call(document.querySelectorAll('[data-theme-toggle]'));

    // App Shell
    els.appView = document.getElementById('app-view');
    els.sidebar = document.getElementById('sidebar');
    els.sidebarBrandBtn = document.getElementById('sidebar-brand-btn');
    els.sidebarBackdrop = document.getElementById('sidebar-backdrop');
    els.sidebarCloseBtn = document.getElementById('sidebar-close-btn');
    els.menuToggleBtn = document.getElementById('menu-toggle-btn');
    els.navItems = Array.prototype.slice.call(document.querySelectorAll('.nav-item[data-section]'));
    els.sidebarUserAvatar = document.getElementById('sidebar-user-avatar');
    els.sidebarUserName = document.getElementById('sidebar-user-name');
    els.sidebarUserRole = document.getElementById('sidebar-user-role');
    els.pageTitle = document.getElementById('page-title');
    els.pageSubtitle = document.getElementById('page-subtitle');
    els.logoutBtn = document.getElementById('logout-btn');

    // Seções
    els.sections = {
      produtos: document.getElementById('section-produtos'),
      dispositivos: document.getElementById('section-dispositivos'),
      entrada: document.getElementById('section-entrada'),
      historico: document.getElementById('section-historico'),
      empresa: document.getElementById('section-empresa'),
    };

    // Produtos
    els.produtoFormCard = document.getElementById('produto-form-card');
    els.produtoFormTitle = document.getElementById('produto-form-title');
    els.produtoFormDesc = document.getElementById('produto-form-desc');
    els.produtoEditBadge = document.getElementById('produto-edit-badge');
    els.produtoForm = document.getElementById('produto-form');
    els.produtoId = document.getElementById('produto-id');
    els.produtoNome = document.getElementById('produto-nome');
    els.produtoNomeError = document.getElementById('produto-nome-error');
    els.produtoMarca = document.getElementById('produto-marca');
    els.produtoPeso = document.getElementById('produto-peso');
    els.produtoPesoError = document.getElementById('produto-peso-error');
    els.produtoUnidade = document.getElementById('produto-unidade');
    els.produtoUnidadeError = document.getElementById('produto-unidade-error');
    els.produtoSubmitBtn = document.getElementById('produto-submit-btn');
    els.produtoCancelEditBtn = document.getElementById('produto-cancel-edit-btn');
    els.produtosCountBadge = document.getElementById('produtos-count-badge');
    els.produtosSearch = document.getElementById('produtos-search');
    els.produtosRefreshBtn = document.getElementById('produtos-refresh-btn');
    els.produtosTbody = document.getElementById('produtos-tbody');

    // Dispositivos
    els.dispositivoForm = document.getElementById('dispositivo-form');
    els.dispositivoIdentificador = document.getElementById('dispositivo-identificador');
    els.dispositivoIdentificadorError = document.getElementById('dispositivo-identificador-error');
    els.dispositivoPesoMaximo = document.getElementById('dispositivo-peso-maximo');
    els.dispositivoPesoMaximoError = document.getElementById('dispositivo-peso-maximo-error');
    els.dispositivoStatus = document.getElementById('dispositivo-status');
    els.dispositivoStatusError = document.getElementById('dispositivo-status-error');
    els.dispositivoSubmitBtn = document.getElementById('dispositivo-submit-btn');
    els.dispositivosCountBadge = document.getElementById('dispositivos-count-badge');
    els.dispositivosRefreshBtn = document.getElementById('dispositivos-refresh-btn');
    els.dispositivosGrid = document.getElementById('dispositivos-grid');

    // Nova Entrada
    els.entradaSuccessBanner = document.getElementById('entrada-success-banner');
    els.entradaGoHistoricoBtn = document.getElementById('entrada-go-historico-btn');
    els.entradaReloadOptionsBtn = document.getElementById('entrada-reload-options-btn');
    els.entradaForm = document.getElementById('entrada-form');
    els.entradaProduto = document.getElementById('entrada-produto');
    els.entradaProdutoError = document.getElementById('entrada-produto-error');
    els.entradaDispositivo = document.getElementById('entrada-dispositivo');
    els.entradaDispositivoError = document.getElementById('entrada-dispositivo-error');
    els.entradaQuantidade = document.getElementById('entrada-quantidade');
    els.entradaQuantidadeError = document.getElementById('entrada-quantidade-error');
    els.entradaNotaFiscal = document.getElementById('entrada-nota-fiscal');
    els.entradaObservacao = document.getElementById('entrada-observacao');
    els.entradaSubmitBtn = document.getElementById('entrada-submit-btn');
    els.entradaResetBtn = document.getElementById('entrada-reset-btn');

    // Histórico
    els.statTotal = document.getElementById('stat-total');
    els.statEntradas = document.getElementById('stat-entradas');
    els.statSaidas = document.getElementById('stat-saidas');
    els.statPendentes = document.getElementById('stat-pendentes');
    els.historicoCountBadge = document.getElementById('historico-count-badge');
    els.filterPills = Array.prototype.slice.call(document.querySelectorAll('.filter-pill[data-filter]'));
    els.historicoRefreshBtn = document.getElementById('historico-refresh-btn');
    els.historicoTbody = document.getElementById('historico-tbody');

    // Dados da Empresa
    els.empresaHeroName = document.getElementById('empresa-hero-name');
    els.empresaHeroStatus = document.getElementById('empresa-hero-status');
    els.empresaHeroSubtitle = document.getElementById('empresa-hero-subtitle');
    els.empresaRefreshBtn = document.getElementById('empresa-refresh-btn');
    els.empresaContent = document.getElementById('empresa-content');
  }

  function bindEvents() {
    // Autenticação
    els.loginForm.addEventListener('submit', handleLoginSubmit);
    els.togglePasswordBtn.addEventListener('click', togglePasswordVisibility);
    els.logoutBtn.addEventListener('click', handleLogout);
    attachAutoClearErrors(els.loginForm);

    // Tema (Login + Topbar)
    els.themeToggleBtns.forEach(function (btn) {
      btn.addEventListener('click', toggleTheme);
    });

    // Menu & Sidebar (Desktop + Mobile)
    if (els.sidebarBrandBtn) {
      els.sidebarBrandBtn.addEventListener('click', function () {
        switchSection('empresa');
      });
    }
    els.navItems.forEach(function (btn) {
      btn.addEventListener('click', function () {
        switchSection(btn.dataset.section);
      });
    });
    els.menuToggleBtn.addEventListener('click', function () {
      setSidebarOpen(true);
    });
    els.sidebarCloseBtn.addEventListener('click', function () {
      setSidebarOpen(false);
    });
    els.sidebarBackdrop.addEventListener('click', function () {
      setSidebarOpen(false);
    });
    global.addEventListener('resize', handleViewportResize);

    // Produtos
    els.produtoForm.addEventListener('submit', handleProdutoSubmit);
    els.produtoCancelEditBtn.addEventListener('click', exitProdutoEditMode);
    els.produtosRefreshBtn.addEventListener('click', function () {
      loadProdutos(els.produtosRefreshBtn);
    });
    els.produtosSearch.addEventListener('input', function () {
      state.produtosSearch = els.produtosSearch.value;
      renderProdutosTable();
    });
    els.produtosTbody.addEventListener('click', function (event) {
      const btn = event.target.closest('button[data-action]');
      if (!btn) {
        return;
      }
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      if (action === 'edit-produto') {
        startEditProduto(id);
      } else if (action === 'delete-produto') {
        openDeleteProdutoModal(id);
      }
    });
    attachAutoClearErrors(els.produtoForm);

    // Modal de confirmação
    els.confirmModalCancel.addEventListener('click', closeConfirmModal);
    els.confirmModalConfirm.addEventListener('click', handleConfirmDeleteProduto);
    els.confirmModal.addEventListener('click', function (event) {
      if (event.target === els.confirmModal) {
        closeConfirmModal();
      }
    });
    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape') {
        if (!els.confirmModal.hidden) {
          closeConfirmModal();
        } else if (isMobileViewport() && state.sidebarOpen) {
          setSidebarOpen(false);
        }
      }
    });

    // Dispositivos
    els.dispositivoForm.addEventListener('submit', handleDispositivoSubmit);
    els.dispositivosRefreshBtn.addEventListener('click', function () {
      loadDispositivos(els.dispositivosRefreshBtn);
    });
    attachAutoClearErrors(els.dispositivoForm);

    // Nova Entrada
    els.entradaForm.addEventListener('submit', handleEntradaSubmit);
    els.entradaResetBtn.addEventListener('click', function () {
      clearFormErrors(els.entradaForm);
      els.entradaSuccessBanner.hidden = true;
    });
    els.entradaReloadOptionsBtn.addEventListener('click', function () {
      loadEntradaOptions(els.entradaReloadOptionsBtn);
    });
    els.entradaGoHistoricoBtn.addEventListener('click', function () {
      switchSection('historico');
    });
    attachAutoClearErrors(els.entradaForm);

    // Histórico
    els.filterPills.forEach(function (pill) {
      pill.addEventListener('click', function () {
        setHistoricoFilter(pill.dataset.filter);
      });
    });
    els.historicoRefreshBtn.addEventListener('click', function () {
      loadHistorico(els.historicoRefreshBtn);
    });

    // Dados da Empresa
    if (els.empresaRefreshBtn) {
      els.empresaRefreshBtn.addEventListener('click', function () {
        loadEmpresa(els.empresaRefreshBtn);
      });
    }
    if (els.empresaContent) {
      els.empresaContent.addEventListener('click', function (event) {
        const retryBtn = event.target.closest('button[data-action="retry-empresa"]');
        if (retryBtn) {
          loadEmpresa();
        }
      });
    }
  }

  function init() {
    cacheElements();
    applyTheme(getSavedTheme(), false);
    bindEvents();
    API.setUnauthorizedHandler(handleSessionExpired);

    const sessionUser = API.getSessionUser();
    if (sessionUser) {
      enterApp(sessionUser);
    } else {
      showLoginScreen();
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
