(function (global) {
  'use strict';

  const FafnirConfig = Object.freeze({
    API_BASE_URL: 'https://fafnir-1dkf.onrender.com',
    API_VERSION: 'v1',
    DEFAULT_PAGE: 0,
    DEFAULT_PAGE_SIZE: 100,
    TIMEZONE: 'America/Sao_Paulo',
    STORAGE_KEYS: Object.freeze({
      TOKEN: 'fafnir_auth_token',
      USER_EMAIL: 'fafnir_user_email',
      THEME: 'fafnir_theme',
    }),
    UNIDADES_MEDIDA: Object.freeze(['G', 'KG', 'ML', 'L', 'UN', 'CX']),
    DISPOSITIVO_STATUS: Object.freeze(['EXECUTANDO', 'INTERROMPIDO', 'INDISPONIVEL']),
    LANCAMENTO_TIPOS: Object.freeze(['ENTRADA', 'SAIDA', 'AJUSTE']),
  });

  global.FafnirConfig = FafnirConfig;
})(window);
