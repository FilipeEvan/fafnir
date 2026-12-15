(function (global) {
  'use strict';

  const Config = global.FafnirConfig;
  let unauthorizedHandler = null;

  /**
   * Erro estruturado retornado pelo cliente HTTP da API Fafnir.
   */
  class ApiError extends Error {
    constructor(message, status, details, isUnauthorized, isNetworkError, url) {
      super(message);
      this.name = 'ApiError';
      this.status = status || 0;
      this.details = details || null;
      this.isUnauthorized = Boolean(isUnauthorized);
      this.isNetworkError = Boolean(isNetworkError);
      this.url = url || '';
    }
  }

  /**
   * Monta a URL completa sem barras duplicadas (ex.: https://fafnir-1dkf.onrender.com/login).
   */
  function buildUrl(path) {
    const base = String(Config.API_BASE_URL || '').replace(/\/+$/, '');
    const cleanPath = String(path || '').replace(/^\/+/, '');
    return cleanPath ? base + '/' + cleanPath : base;
  }

  /**
   * Decodifica o payload de um JWT em Base64URL preservando caracteres UTF-8.
   */
  function decodeJwtPayload(token) {
    if (!token || typeof token !== 'string') {
      return null;
    }

    const parts = token.trim().split('.');
    if (parts.length !== 3) {
      return null;
    }

    try {
      let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const remainder = base64.length % 4;
      if (remainder === 2) {
        base64 += '==';
      } else if (remainder === 3) {
        base64 += '=';
      } else if (remainder === 1) {
        return null;
      }

      const binaryStr = global.atob(base64);
      const bytes = new Uint8Array(binaryStr.length);
      for (let i = 0; i < binaryStr.length; i += 1) {
        bytes[i] = binaryStr.charCodeAt(i);
      }

      let jsonStr;
      if (typeof TextDecoder !== 'undefined') {
        jsonStr = new TextDecoder('utf-8').decode(bytes);
      } else {
        jsonStr = decodeURIComponent(
          Array.prototype.map
            .call(bytes, function (byte) {
              return '%' + ('00' + byte.toString(16)).slice(-2);
            })
            .join('')
        );
      }

      const payload = JSON.parse(jsonStr);
      return payload && typeof payload === 'object' ? payload : null;
    } catch (_err) {
      return null;
    }
  }

  function isPayloadExpired(payload) {
    if (!payload || typeof payload.exp !== 'number') {
      return false;
    }
    return Date.now() >= payload.exp * 1000;
  }

  function getToken() {
    try {
      return global.localStorage.getItem(Config.STORAGE_KEYS.TOKEN) || null;
    } catch (_err) {
      return null;
    }
  }

  function saveSession(token, fallbackEmail) {
    try {
      global.localStorage.setItem(Config.STORAGE_KEYS.TOKEN, token);
      if (fallbackEmail) {
        global.localStorage.setItem(Config.STORAGE_KEYS.USER_EMAIL, fallbackEmail);
      }
    } catch (_err) {
      // Ignora falhas de armazenamento caso storage esteja restrito
    }
  }

  function clearSession() {
    try {
      global.localStorage.removeItem(Config.STORAGE_KEYS.TOKEN);
      global.localStorage.removeItem(Config.STORAGE_KEYS.USER_EMAIL);
    } catch (_err) {
      // Ignora falhas de armazenamento
    }
  }

  const ROLE_LABELS = Object.freeze({
    ADMINISTRADOR: 'Administrador',
    ADMIN: 'Administrador',
    EDITOR: 'Editor',
    LEITOR: 'Leitor',
  });

  const ROLE_PRIORITY = ['ADMINISTRADOR', 'ADMIN', 'EDITOR', 'LEITOR'];

  /**
   * Normaliza e converte papel/role vindo da API ou JWT (removendo prefixos ROLE_ / SCOPE_)
   * para rótulo amigável: Administrador, Editor ou Leitor.
   */
  function formatUserRole(rawRole) {
    if (!rawRole) {
      return '';
    }

    const tokens = [];

    function collect(value) {
      if (!value) {
        return;
      }
      if (Array.isArray(value)) {
        value.forEach(collect);
        return;
      }
      if (typeof value === 'object') {
        collect(value.papel || value.role || value.authority || value.name || value.nome);
        return;
      }
      if (typeof value === 'string') {
        value
          .split(/[\s,;]+/)
          .map(function (part) {
            return part.trim();
          })
          .filter(Boolean)
          .forEach(function (part) {
            tokens.push(part);
          });
      }
    }

    collect(rawRole);

    if (tokens.length === 0) {
      return '';
    }

    const normalized = tokens
      .map(function (token) {
        return token
          .toUpperCase()
          .replace(/^(ROLE_|SCOPE_)+/i, '')
          .trim();
      })
      .filter(Boolean);

    for (let i = 0; i < ROLE_PRIORITY.length; i += 1) {
      const key = ROLE_PRIORITY[i];
      if (normalized.indexOf(key) !== -1) {
        return ROLE_LABELS[key];
      }
    }

    const genericScopes = ['OPENID', 'PROFILE', 'EMAIL', 'READ', 'WRITE'];
    const custom = normalized.find(function (token) {
      return genericScopes.indexOf(token) === -1;
    });

    if (!custom) {
      return '';
    }

    return custom.charAt(0).toUpperCase() + custom.slice(1).toLowerCase();
  }

  /**
   * Extrai o perfil de acesso de um payload JWT ou objeto de usuário da API.
   */
  function extractRoleFromSource(source) {
    if (!source || typeof source !== 'object') {
      return '';
    }
    const candidates = [
      source.papel,
      source.role,
      source.roles,
      source.authorities,
      source.scope,
    ];
    for (let i = 0; i < candidates.length; i += 1) {
      const label = formatUserRole(candidates[i]);
      if (label) {
        return label;
      }
    }
    return '';
  }

  /**
   * Extrai o identificador da empresa (empresaId) de um payload JWT ou objeto de usuário da API.
   */
  function extractEmpresaIdFromSource(source) {
    if (!source || typeof source !== 'object') {
      return null;
    }

    const directCandidates = [
      source.empresaId,
      source.empresa_id,
      source.companyId,
      source.tenantId,
    ];

    for (let i = 0; i < directCandidates.length; i += 1) {
      const val = directCandidates[i];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return val;
      }
    }

    if (source.empresa && typeof source.empresa === 'object') {
      const nestedId =
        source.empresa.id !== undefined && source.empresa.id !== null
          ? source.empresa.id
          : source.empresa.empresaId;
      if (nestedId !== undefined && nestedId !== null && String(nestedId).trim() !== '') {
        return nestedId;
      }
    } else if (
      (typeof source.empresa === 'string' || typeof source.empresa === 'number') &&
      String(source.empresa).trim() !== ''
    ) {
      return source.empresa;
    }

    return null;
  }

  /**
   * Retorna os dados extraídos do JWT salvo no localStorage, ou null se ausente/inválido/expirado.
   */
  function getSessionUser() {
    const token = getToken();
    if (!token) {
      return null;
    }

    const payload = decodeJwtPayload(token);
    if (!payload || isPayloadExpired(payload)) {
      clearSession();
      return null;
    }

    let fallbackEmail = '';
    try {
      fallbackEmail = global.localStorage.getItem(Config.STORAGE_KEYS.USER_EMAIL) || '';
    } catch (_err) {
      fallbackEmail = '';
    }

    const email = payload.email || fallbackEmail || '';
    const displayName =
      payload.nomeCompleto ||
      payload.nome ||
      payload.username ||
      email ||
      'Usuário';
    const roleLabel = extractRoleFromSource(payload);

    return {
      token: token,
      usuarioId: payload.sub !== undefined && payload.sub !== null ? payload.sub : null,
      empresaId: extractEmpresaIdFromSource(payload),
      displayName: String(displayName),
      email: email ? String(email) : '',
      roleLabel: roleLabel,
      exp: typeof payload.exp === 'number' ? payload.exp : null,
      payload: payload,
    };
  }

  function setUnauthorizedHandler(fn) {
    unauthorizedHandler = typeof fn === 'function' ? fn : null;
  }

  /**
   * Suporta listagens paginadas do Spring Boot ({ content: [...] }) ou arrays diretos ([...]).
   */
  function extractCollection(data) {
    if (Array.isArray(data)) {
      return data;
    }
    if (data && Array.isArray(data.content)) {
      return data.content;
    }
    return [];
  }

  /**
   * Formata o objeto/array `errors` retornado em validações HTTP 400 do Spring Boot.
   */
  function formatValidationErrors(errors) {
    if (!errors) {
      return '';
    }

    if (typeof errors === 'string') {
      return errors;
    }

    if (Array.isArray(errors)) {
      const messages = errors
        .map(function (item) {
          if (typeof item === 'string') {
            return item;
          }
          if (item && typeof item === 'object') {
            const field = item.field || item.campo || item.name || '';
            const msg = item.message || item.defaultMessage || item.mensagem || item.error || '';
            if (field && msg) {
              return field + ': ' + msg;
            }
            return msg || field;
          }
          return '';
        })
        .filter(Boolean);
      return messages.join(' | ');
    }

    if (typeof errors === 'object') {
      const entries = Object.entries(errors)
        .map(function (entry) {
          const field = entry[0];
          const val = entry[1];
          const msg = Array.isArray(val) ? val.join(', ') : String(val || '');
          return msg ? field + ': ' + msg : '';
        })
        .filter(Boolean);
      return entries.join(' | ');
    }

    return '';
  }

  /**
   * Converte códigos HTTP e payloads de erro em mensagens claras em português.
   */
  function extractErrorMessage(status, data, isLoginEndpoint) {
    const errorsText =
      data && typeof data === 'object'
        ? formatValidationErrors(data.errors || data.fieldErrors || data.campos)
        : '';

    const apiMessage =
      data && typeof data === 'object'
        ? data.message || data.mensagem || data.detail || data.error || ''
        : typeof data === 'string' && data.trim()
          ? data.trim()
          : '';

    let combinedDetail = '';
    if (apiMessage && errorsText && errorsText.indexOf(apiMessage) === -1) {
      combinedDetail = apiMessage + ' — ' + errorsText;
    } else {
      combinedDetail = errorsText || apiMessage;
    }

    if (isLoginEndpoint) {
      if (status === 401 || status === 403) {
        return 'E-mail ou senha incorretos.';
      }
      if (status === 400 || status >= 500) {
        return combinedDetail
          ? 'HTTP ' + status + ': ' + combinedDetail
          : 'Erro HTTP ' + status + ' ao realizar login.';
      }
      return combinedDetail
        ? 'HTTP ' + status + ': ' + combinedDetail
        : 'Não foi possível concluir o login (HTTP ' + status + ').';
    }

    if (status === 400) {
      if (combinedDetail) {
        return combinedDetail;
      }
      return 'Dados inválidos. Verifique os campos informados e tente novamente.';
    }

    if (status === 401) {
      return 'Sua sessão expirou. Faça login novamente.';
    }

    if (status === 403) {
      return apiMessage || 'Acesso negado. Você não tem permissão para realizar esta operação.';
    }

    if (status === 404) {
      return apiMessage || 'Recurso não encontrado.';
    }

    if (status >= 500) {
      return combinedDetail
        ? 'Erro interno no servidor (HTTP ' + status + '): ' + combinedDetail
        : 'Erro interno no servidor (HTTP ' + status + '). Tente novamente em alguns instantes.';
    }

    return combinedDetail || 'Não foi possível concluir a requisição (HTTP ' + status + ').';
  }

  /**
   * Executa uma requisição HTTP contra a API REST do Fafnir.
   */
  async function request(path, options) {
    const opts = options || {};
    const method = opts.method || 'GET';
    const requiresAuth = opts.requiresAuth !== false;
    const hasBody = opts.body !== undefined && opts.body !== null;
    const url = buildUrl(path);

    const headers = {
      'X-API-VERSION': Config.API_VERSION,
    };

    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }

    if (requiresAuth) {
      const token = getToken();
      if (!token) {
        clearSession();
        if (unauthorizedHandler) {
          unauthorizedHandler('Sua sessão expirou. Faça login novamente.');
        }
        throw new ApiError('Sua sessão expirou. Faça login novamente.', 401, null, true, false, url);
      }
      headers.Authorization = 'Bearer ' + token;
    }

    const fetchConfig = {
      method: method,
      headers: headers,
    };

    if (hasBody) {
      fetchConfig.body = JSON.stringify(opts.body);
    }

    // 1) Fase de rede: somente falhas sem resposta HTTP (rede/CORS/servidor offline)
    let response;
    try {
      response = await global.fetch(url, fetchConfig);
    } catch (networkErr) {
      console.error('[Fafnir API] Erro de rede/CORS (sem resposta HTTP):', {
        method: method,
        url: url,
        status: null,
        errorName: networkErr && networkErr.name ? networkErr.name : 'Error',
        errorMessage: networkErr && networkErr.message ? networkErr.message : String(networkErr),
        error: networkErr,
      });
      throw new ApiError(
        'Não foi possível conectar ao servidor (verifique CORS ou se a API no Render já iniciou)',
        0,
        networkErr,
        false,
        true,
        url
      );
    }

    // 2) Fase de leitura do corpo da resposta HTTP recebida
    let rawText = '';
    let data = null;
    if (response.status !== 204) {
      try {
        rawText = await response.text();
      } catch (readErr) {
        console.error('[Fafnir API] Erro ao ler corpo da resposta HTTP:', {
          method: method,
          url: url,
          status: response.status,
          error: readErr,
        });
        rawText = '';
      }

      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch (_parseErr) {
          data = rawText;
        }
      }
    }

    // 3) Fase de resposta HTTP com erro (response.ok === false)
    if (!response.ok) {
      const cleanPath = String(path || '').replace(/^\/+/, '').split('?')[0];
      const isLoginEndpoint = !requiresAuth && cleanPath === 'login';
      const message = extractErrorMessage(response.status, data, isLoginEndpoint);

      console.error('[Fafnir API] Resposta HTTP de erro:', {
        method: method,
        url: url,
        status: response.status,
        statusText: response.statusText,
        body: data !== null ? data : rawText,
      });

      if (response.status === 401 && requiresAuth) {
        clearSession();
        if (unauthorizedHandler) {
          unauthorizedHandler(message);
        }
        throw new ApiError(message, 401, data, true, false, url);
      }

      throw new ApiError(message, response.status, data, false, false, url);
    }

    return data;
  }

  /**
   * Endpoints REST do Fafnir
   */
  async function login(email, senha) {
    const loginUrl = buildUrl('/login');
    const data = await request('/login', {
      method: 'POST',
      requiresAuth: false,
      body: {
        email: email,
        senha: senha,
      },
    });

    const token =
      typeof data === 'string'
        ? data.trim()
        : data && typeof data === 'object'
          ? data.accessToken || data.token || data.jwt || ''
          : '';

    if (!token) {
      console.error('[Fafnir API] Resposta de login sem token:', {
        url: loginUrl,
        status: 200,
        body: data,
      });
      throw new ApiError(
        'Resposta de autenticação inválida: token não encontrado.',
        200,
        data,
        false,
        false,
        loginUrl
      );
    }

    const payload = decodeJwtPayload(token);
    if (!payload) {
      console.error('[Fafnir API] Token JWT recebido em formato inválido:', {
        url: loginUrl,
        status: 200,
        body: data,
      });
      throw new ApiError('Token JWT recebido em formato inválido.', 200, data, false, false, loginUrl);
    }

    saveSession(token, email);
    return {
      token: token,
      user: getSessionUser(),
    };
  }

  async function obterUsuario(usuarioId) {
    return request('/usuarios/' + encodeURIComponent(usuarioId), {
      method: 'GET',
    });
  }

  async function obterEmpresa(empresaId) {
    return request('/empresas/' + encodeURIComponent(empresaId), {
      method: 'GET',
    });
  }

  /**
   * Consulta GET /empresas/{empresaId} resolvendo o empresaId a partir do JWT
   * ou, caso ausente no token, a partir de GET /usuarios/{usuarioId}.
   */
  async function obterEmpresaDoUsuario(knownEmpresaId) {
    let resolvedEmpresaId =
      knownEmpresaId !== undefined && knownEmpresaId !== null && String(knownEmpresaId).trim() !== ''
        ? knownEmpresaId
        : null;

    if (resolvedEmpresaId === null) {
      const session = getSessionUser();
      if (!session) {
        clearSession();
        if (unauthorizedHandler) {
          unauthorizedHandler('Sua sessão expirou. Faça login novamente.');
        }
        throw new ApiError('Sua sessão expirou. Faça login novamente.', 401, null, true, false, buildUrl('/empresas'));
      }

      resolvedEmpresaId = session.empresaId;

      if (resolvedEmpresaId === null && session.usuarioId !== null && session.usuarioId !== undefined) {
        const usuario = await obterUsuario(session.usuarioId);
        resolvedEmpresaId = extractEmpresaIdFromSource(usuario);
      }
    }

    if (resolvedEmpresaId === null || resolvedEmpresaId === undefined || String(resolvedEmpresaId).trim() === '') {
      throw new ApiError(
        'Não foi possível identificar a empresa vinculada à sua conta.',
        400,
        null,
        false,
        false,
        buildUrl('/empresas')
      );
    }

    const empresa = await obterEmpresa(resolvedEmpresaId);
    return {
      empresaId: resolvedEmpresaId,
      empresa: empresa,
    };
  }

  async function listarProdutos(page, size) {
    const p = page !== undefined ? page : Config.DEFAULT_PAGE;
    const s = size !== undefined ? size : Config.DEFAULT_PAGE_SIZE;
    const data = await request('/produtos?page=' + p + '&size=' + s, { method: 'GET' });
    return extractCollection(data);
  }

  async function criarProduto(payload) {
    return request('/produtos', {
      method: 'POST',
      body: payload,
    });
  }

  async function atualizarProduto(id, payload) {
    return request('/produtos/' + encodeURIComponent(id), {
      method: 'PUT',
      body: payload,
    });
  }

  async function excluirProduto(id) {
    return request('/produtos/' + encodeURIComponent(id), {
      method: 'DELETE',
    });
  }

  async function listarDispositivos(page, size) {
    const p = page !== undefined ? page : Config.DEFAULT_PAGE;
    const s = size !== undefined ? size : Config.DEFAULT_PAGE_SIZE;
    const data = await request('/dispositivos?page=' + p + '&size=' + s, { method: 'GET' });
    return extractCollection(data);
  }

  async function criarDispositivo(payload) {
    return request('/dispositivos', {
      method: 'POST',
      body: payload,
    });
  }

  async function listarLancamentos(page, size) {
    const p = page !== undefined ? page : Config.DEFAULT_PAGE;
    const s = size !== undefined ? size : Config.DEFAULT_PAGE_SIZE;
    const data = await request('/lancamentos?page=' + p + '&size=' + s, { method: 'GET' });
    return extractCollection(data);
  }

  async function criarLancamento(payload) {
    return request('/lancamentos', {
      method: 'POST',
      body: payload,
    });
  }

  global.FafnirAPI = Object.freeze({
    ApiError: ApiError,
    decodeJwtPayload: decodeJwtPayload,
    getToken: getToken,
    getSessionUser: getSessionUser,
    clearSession: clearSession,
    setUnauthorizedHandler: setUnauthorizedHandler,
    extractCollection: extractCollection,
    formatUserRole: formatUserRole,
    extractRoleFromSource: extractRoleFromSource,
    extractEmpresaIdFromSource: extractEmpresaIdFromSource,
    login: login,
    obterUsuario: obterUsuario,
    obterEmpresa: obterEmpresa,
    obterEmpresaDoUsuario: obterEmpresaDoUsuario,
    listarProdutos: listarProdutos,
    criarProduto: criarProduto,
    atualizarProduto: atualizarProduto,
    excluirProduto: excluirProduto,
    listarDispositivos: listarDispositivos,
    criarDispositivo: criarDispositivo,
    listarLancamentos: listarLancamentos,
    criarLancamento: criarLancamento,
  });
})(window);
