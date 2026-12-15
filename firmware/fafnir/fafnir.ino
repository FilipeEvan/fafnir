// aumenta o tamanho da pilha de execução para suportar requisições https e manipulação de json
SET_LOOP_TASK_STACK_SIZE(16384);

// inclui as bibliotecas necessárias para a balança, conectividade, json e cálculos matemáticos
#include <HX711.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <math.h>

// define os pinos de comunicação da célula de carga (hx711)
#define pin_dt 16
#define pin_sck 4

// define os pinos dos leds de sinalização e do buzzer
#define pin_led_verde 25
#define pin_led_amarelo 26
#define pin_led_vermelho 27
#define pin_buzzer 33

// define as credenciais da rede wi-fi para uso em ambiente físico
const char* SSID = "Evangelista";
const char* PASSWORD = "Marcos30#";

// define a url base e as credenciais de autenticação na api
const String BASE_URL = "https://fafnir-1dkf.onrender.com";
const String HTTP_EMAIL = "filipegelista@gmail.com";
const String HTTP_PASSWORD = "Senh@1234567";

// define o id da empresa caso o usuário seja administrador sem empresa vinculada no token
const String EMPRESA_ID = "";

// define um endereço mac fixo para testes caso necessário
const String MAC_ADDRESS = "";

// define os tempos mínimos de estabilização e os intervalos de verificação em milissegundos
const unsigned long TEMPO_ESTABILIZACAO_ENTRADA = 15000;
const unsigned long TEMPO_ESTABILIZACAO_SAIDA = 10000;
const unsigned long INTERVALO_REVERIFICACAO_ALERTA = 15000;
const unsigned long INTERVALO_VERIFICACAO_PRODUTO = 15000;
const unsigned long INTERVALO_VERIFICACAO_ENTRADA = 15000;
const unsigned long INTERVALO_RETENTATIVA_CONEXAO = 15000;
const unsigned long INTERVALO_LEITURA_CICLO = 500;

// enumera os estados visuais de sinalização da base inteligente
enum EstadoSinalizacao {
  INICIALIZANDO,
  MODO_ESPERA,
  MONITORANDO,
  ESTOQUE_ZERADO,
  AGUARDANDO_ENTRADA,
  ESTABILIZANDO,
  ERRO_WIFI,
  ERRO_API,
  ALERTA_ENTRADA,
  ALERTA_OBJETO_SEM_PRODUTO,
  SOBRECARGA
};

// controla o estado atual, a alternância não bloqueante dos leds e o pulso contínuo do buzzer
EstadoSinalizacao estado = INICIALIZANDO;
unsigned long ultimoPiscaLed = 0;
bool estadoPiscaLed = false;
unsigned long ultimoPulsoBuzzer = 0;
bool buzzerAlertaAtivo = false;

// controla a tarefa paralela que imprime pontos de progresso durante operações bloqueantes
TaskHandle_t handleTarefaProgresso = NULL;
volatile bool tarefaProgressoAtiva = false;

// armazena o token jwt retornado na autenticação
String accessToken = "";

// armazena os dados cadastrais e o saldo atual do dispositivo
String dispositivoId = "";
String produtoId = "";
String identificador = "";
float pesoMaximo = 20.0;
int quantidade = 0;
float peso = 0.0;

// armazena os dados do produto e as variáveis de controle de monitoramento e auto-recuperação
String produtoNome = "";
String unidadeMedida = "";
String notaFiscalAtual = "";
float pesoUnitario = 0.0;
float pesoAnterior = 0.0;
String lancamentoPendenteId = "";
bool alertaEntradaPendente = false;
bool alertaReenvioPendente = false;
bool dispositivoPendenteAtualizacao = false;
unsigned long ultimaVerificacaoAlerta = 0;
unsigned long ultimaVerificacaoEntradaPendente = 0;
unsigned long ultimaTentativaDispositivo = 0;

// instancia o controlador da célula de carga
HX711 scale;

// declara os protótipos das funções auxiliares de log, json e tratamento de erros
void tarefaPontosProgresso(void *param);
void iniciarProgresso(const String &mensagem);
void finalizarProgresso(const String &conclusao);
String lerStringJson(JsonVariant campo);
String extrairErroApi(const String &responseBody);
void registrarErroApi(const String &operacao, int responseCode, HTTPClient &http);

// declara os protótipos das funções de sinalização visual e sonora
void setLeds(bool verde, bool amarelo, bool vermelho);
void pararBuzzerAlerta();
void setEstadoSinalizacao(EstadoSinalizacao novoEstado, bool forcar);
void atualizarIndicadores();
void restoreEstadoAtual();
void tocarBipe(int frequencia, int duracaoMs, int repeticoes = 1, int pausaMs = 80);
void signalEntrada();
void signalSaida();

// declara os protótipos das funções de rede, monitoramento e comunicação com a api
bool checkWifi();
void syncConfig();
bool login();
bool getAllDispositivos(bool tentarRenovar = true);
bool getOneProduto(bool tentarRenovar = true);
void checkProduto();
void monitorScale();
void handlePeso(float pesoAtual);
int getAllLancamentos(String &lancamentoId, String &produtoIdEntrada, String &usuarioId, int &quantidadeEntrada, String &notaFiscal, String &observacao, bool tentarRenovar = true, bool logIgnorado = false);
bool getUltimaNotaFiscal(bool tentarRenovar = true);
bool updateLancamento(String lancamentoId, String usuarioId, int quantidadeEntrada, String notaFiscal, float pesoUnitarioEntrada, float pesoTotalEntrada, String observacao, bool tentarRenovar = true);
bool saveLancamento(String tipo, int quantidadeLancamento, float pesoTotal, bool tentarRenovar = true);
bool updateDispositivo(int novaQuantidade, float novoPeso, bool tentarRenovar = true);

// inicializa a comunicação serial, os periféricos, a rede wi-fi, a balança e os dados da api
void setup() {
  Serial.begin(115200);
  delay(500);

  pinMode(pin_led_verde, OUTPUT);
  pinMode(pin_led_amarelo, OUTPUT);
  pinMode(pin_led_vermelho, OUTPUT);
  pinMode(pin_buzzer, OUTPUT);

  setLeds(false, false, false);
  pararBuzzerAlerta();
  setEstadoSinalizacao(INICIALIZANDO, true);
  tocarBipe(1200, 100, 1, 0);

  WiFi.mode(WIFI_STA);
  Serial.print("Conectando ao Wi-Fi");
  WiFi.begin(SSID, PASSWORD);

  int tentativasWifi = 0;
  while (WiFi.status() != WL_CONNECTED && tentativasWifi < 20) {
    atualizarIndicadores();
    delay(250);
    atualizarIndicadores();
    delay(250);
    Serial.print(".");
    tentativasWifi++;
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println(" Conectado.");
    Serial.println("Endereço IP: " + WiFi.localIP().toString() + ".");
  } else {
    Serial.println(" Falhou.");
    Serial.println("[ERRO] Falha na conexão inicial com a rede Wi-Fi. Novas tentativas ocorrem automaticamente.");
    setEstadoSinalizacao(ERRO_WIFI, true);
    tocarBipe(400, 250, 2, 100);
  }

  identificador = (MAC_ADDRESS.length() > 0) ? MAC_ADDRESS : WiFi.macAddress();
  Serial.println("Identificador (MAC): " + identificador + ".");

  Serial.flush();
  delay(1000);

  iniciarProgresso("Inicializando a balança");
  scale.begin(pin_dt, pin_sck);
  scale.set_scale(100100.0);
  delay(500);
  scale.tare(20);
  finalizarProgresso("Inicializada.");

  if (WiFi.status() == WL_CONNECTED) {
    syncConfig();
  }
}

// gerencia a sinalização visual/sonora, reconexão, modo de espera e monitoramento contínuo
void loop() {
  static unsigned long ultimaTentativaConfig = millis();
  static unsigned long ultimoCicloLeitura = 0;

  // atualiza o piscar dos leds e o buzzer contínuo de alerta de forma não bloqueante
  atualizarIndicadores();

  if (millis() - ultimoCicloLeitura < INTERVALO_LEITURA_CICLO) {
    delay(50);
    return;
  }
  ultimoCicloLeitura = millis();

  if (!checkWifi()) {
    return;
  }

  bool configuracaoPendente = (accessToken.length() == 0) ||
                              (dispositivoId.length() == 0) ||
                              (produtoId.length() > 0 && pesoUnitario <= 0.0);

  if (configuracaoPendente) {
    if (millis() - ultimaTentativaConfig >= INTERVALO_RETENTATIVA_CONEXAO) {
      ultimaTentativaConfig = millis();
      Serial.println("Sincronizando novamente as configurações iniciais na API.");
      syncConfig();
    }
    return;
  }

  if (dispositivoPendenteAtualizacao && (millis() - ultimaTentativaDispositivo >= INTERVALO_RETENTATIVA_CONEXAO)) {
    ultimaTentativaDispositivo = millis();
    Serial.println("Reenviando a atualização de saldo pendente do dispositivo.");
    if (updateDispositivo(quantidade, peso)) {
      dispositivoPendenteAtualizacao = false;
      if (quantidade == 0) {
        produtoId = "";
        produtoNome = "";
        unidadeMedida = "";
        pesoUnitario = 0.0;
        lancamentoPendenteId = "";
        notaFiscalAtual = "";
        tocarBipe(900, 180, 2, 100);
        setEstadoSinalizacao(MODO_ESPERA, true);
      } else {
        setEstadoSinalizacao(MONITORANDO, true);
      }
    }
  }

  if (produtoId.length() > 0 && pesoUnitario > 0.0) {
    monitorScale();
  } else {
    checkProduto();
  }
}

// imprime pontos finais periodicamente no monitor serial enquanto uma operação bloqueante permanece ativa
void tarefaPontosProgresso(void *param) {
  while (true) {
    Serial.print(".");
    if (ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(500)) > 0) {
      break;
    }
  }
  tarefaProgressoAtiva = false;
  vTaskDelete(NULL);
}

// exibe a mensagem inicial da operação, silencia o buzzer de alerta durante a chamada e inicia os pontos
void iniciarProgresso(const String &mensagem) {
  pararBuzzerAlerta();
  Serial.print(mensagem);
  tarefaProgressoAtiva = true;

  BaseType_t criada = xTaskCreate(
    tarefaPontosProgresso,
    "PontosProgresso",
    2048,
    NULL,
    1,
    &handleTarefaProgresso
  );

  if (criada != pdPASS) {
    tarefaProgressoAtiva = false;
    handleTarefaProgresso = NULL;
    Serial.print("...");
  }
}

// encerra a impressão de pontos finais e exibe a conclusão da operação
void finalizarProgresso(const String &conclusao) {
  if (handleTarefaProgresso != NULL) {
    xTaskNotifyGive(handleTarefaProgresso);
    unsigned long inicioEspera = millis();
    while (tarefaProgressoAtiva && (millis() - inicioEspera < 1000)) {
      delay(10);
    }
    handleTarefaProgresso = NULL;
  }
  Serial.println(" " + conclusao);
}

// lê com segurança campos json que podem vir como texto, número ou null
String lerStringJson(JsonVariant campo) {
  if (campo.isNull()) {
    return "";
  }
  String valor = campo.as<String>();
  valor.trim();
  if (valor.equalsIgnoreCase("null")) {
    return "";
  }
  return valor;
}

// extrai o texto de erro dos campos "message" ou "errors" retornados em json pela api
String extrairErroApi(const String &responseBody) {
  if (responseBody.length() == 0) {
    return "";
  }

  JsonDocument erroJson;
  DeserializationError error = deserializeJson(erroJson, responseBody);

  if (error) {
    String textoLimpo = responseBody;
    textoLimpo.trim();
    if (textoLimpo.length() > 160) {
      textoLimpo = textoLimpo.substring(0, 160) + "...";
    }
    return textoLimpo;
  }

  String mensagem = "";
  String listaErros = "";

  if (erroJson["message"].is<const char*>()) {
    mensagem = erroJson["message"].as<String>();
  }

  if (!erroJson["errors"].isNull()) {
    JsonVariant errors = erroJson["errors"];

    if (errors.is<JsonArray>()) {
      for (JsonVariant item : errors.as<JsonArray>()) {
        if (listaErros.length() > 0) {
          listaErros += "; ";
        }

        if (item.is<const char*>()) {
          listaErros += item.as<String>();
        } else if (item.is<JsonObject>()) {
          JsonObject obj = item.as<JsonObject>();
          String campo = "";
          if (obj["field"].is<const char*>()) {
            campo = obj["field"].as<String>();
          } else if (obj["campo"].is<const char*>()) {
            campo = obj["campo"].as<String>();
          }

          String msgItem = "";
          if (obj["message"].is<const char*>()) {
            msgItem = obj["message"].as<String>();
          } else if (obj["mensagem"].is<const char*>()) {
            msgItem = obj["mensagem"].as<String>();
          } else if (obj["defaultMessage"].is<const char*>()) {
            msgItem = obj["defaultMessage"].as<String>();
          }

          if (campo.length() > 0 && msgItem.length() > 0) {
            listaErros += campo + ": " + msgItem;
          } else if (msgItem.length() > 0) {
            listaErros += msgItem;
          } else {
            String serializado;
            serializeJson(item, serializado);
            listaErros += serializado;
          }
        } else {
          String serializado;
          serializeJson(item, serializado);
          listaErros += serializado;
        }
      }
    } else if (errors.is<JsonObject>()) {
      for (JsonPair par : errors.as<JsonObject>()) {
        if (listaErros.length() > 0) {
          listaErros += "; ";
        }
        listaErros += String(par.key().c_str()) + ": " + par.value().as<String>();
      }
    } else if (errors.is<const char*>()) {
      listaErros = errors.as<String>();
    }
  }

  if (mensagem.length() > 0 && listaErros.length() > 0) {
    return mensagem + " (" + listaErros + ")";
  }
  if (listaErros.length() > 0) {
    return listaErros;
  }
  if (mensagem.length() > 0) {
    return mensagem;
  }

  if (erroJson["error"].is<const char*>()) {
    return erroJson["error"].as<String>();
  }

  return "";
}

// padroniza o registro de erros http e de conexão exibindo a mensagem extraída da api
void registrarErroApi(const String &operacao, int responseCode, HTTPClient &http) {
  if (responseCode <= 0) {
    Serial.println("[ERRO] Falha de conexão ao " + operacao + ". Código interno: " + String(responseCode) + " (" + http.errorToString(responseCode) + ").");
    return;
  }

  String erroApi = extrairErroApi(http.getString());
  if (erroApi.length() > 0) {
    Serial.println("[ERRO] API ao " + operacao + " (HTTP " + String(responseCode) + "): " + erroApi);
    return;
  }

  if (responseCode == 400) {
    Serial.println("[ERRO] Requisição inválida ao " + operacao + " (HTTP 400).");
  } else if (responseCode == 401) {
    Serial.println("[ERRO] Não autenticado ao " + operacao + " (HTTP 401).");
  } else if (responseCode == 403) {
    Serial.println("[ERRO] Acesso negado ao " + operacao + " (HTTP 403).");
  } else if (responseCode == 404) {
    Serial.println("[ERRO] Recurso não encontrado ao " + operacao + " (HTTP 404).");
  } else if (responseCode == 409) {
    Serial.println("[ERRO] Conflito de dados ao " + operacao + " (HTTP 409).");
  } else if (responseCode == 422) {
    Serial.println("[ERRO] Regra de negócio ou validação violada ao " + operacao + " (HTTP 422).");
  } else if (responseCode == 429) {
    Serial.println("[ERRO] Limite de requisições excedido ao " + operacao + " (HTTP 429).");
  } else if (responseCode >= 500) {
    Serial.println("[ERRO] Erro interno ou indisponibilidade do servidor ao " + operacao + " (HTTP " + String(responseCode) + ").");
  } else {
    Serial.println("[ERRO] Falha inesperada ao " + operacao + " (HTTP " + String(responseCode) + ").");
  }
}

// aciona diretamente o nível lógico dos três leds
void setLeds(bool verde, bool amarelo, bool vermelho) {
  digitalWrite(pin_led_verde, verde ? HIGH : LOW);
  digitalWrite(pin_led_amarelo, amarelo ? HIGH : LOW);
  digitalWrite(pin_led_vermelho, vermelho ? HIGH : LOW);
}

// desliga o buzzer contínuo de alerta
void pararBuzzerAlerta() {
  noTone(pin_buzzer);
  buzzerAlertaAtivo = false;
}

// altera o estado de sinalização e aplica imediatamente o padrão inicial dos leds e buzzer
void setEstadoSinalizacao(EstadoSinalizacao novoEstado, bool forcar) {
  if (!forcar && estado == novoEstado) {
    return;
  }

  bool entrandoModoEspera = (novoEstado == MODO_ESPERA && estado != MODO_ESPERA);

  estado = novoEstado;
  ultimoPiscaLed = millis();
  estadoPiscaLed = true;
  pararBuzzerAlerta();

  switch (estado) {
    case INICIALIZANDO:
    case ESTOQUE_ZERADO:
    case ESTABILIZANDO:
      setLeds(false, true, false);
      break;
    case MODO_ESPERA:
      setLeds(false, true, false);
      if (entrandoModoEspera) {
        tocarBipe(1100, 120, 1, 0);
        Serial.println("\n=== MODO DE ESPERA INICIADO ===");
      }
      break;
    case MONITORANDO:
    case AGUARDANDO_ENTRADA:
      setLeds(true, false, false);
      break;
    case ERRO_WIFI:
    case ERRO_API:
    case SOBRECARGA:
      setLeds(false, false, true);
      break;
    case ALERTA_ENTRADA:
    case ALERTA_OBJETO_SEM_PRODUTO:
      // apaga o led amarelo, acende somente o vermelho e inicia o buzzer contínuo pulsado
      setLeds(false, false, true);
      tone(pin_buzzer, 700);
      buzzerAlertaAtivo = true;
      ultimoPulsoBuzzer = millis();
      break;
  }
}

// executa o piscar dos leds e o alerta sonoro contínuo de forma não bloqueante
void atualizarIndicadores() {
  unsigned long agora = millis();
  unsigned long intervalo = 0;

  switch (estado) {
    case INICIALIZANDO:
      intervalo = 400;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(false, estadoPiscaLed, false);
      }
      break;

    case ESTOQUE_ZERADO:
      intervalo = 1000;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(false, estadoPiscaLed, false);
      }
      break;

    case AGUARDANDO_ENTRADA:
      // verde piscando indica lançamento de entrada pendente aguardando colocar o produto
      intervalo = 500;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(estadoPiscaLed, false, false);
      }
      break;

    case ESTABILIZANDO:
      intervalo = 250;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(false, estadoPiscaLed, false);
      }
      break;

    case ERRO_WIFI:
    case ERRO_API:
      intervalo = 400;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(false, false, estadoPiscaLed);
      }
      break;

    case ALERTA_ENTRADA:
    case ALERTA_OBJETO_SEM_PRODUTO:
      // mantém amarelo apagado e pisca somente o vermelho
      intervalo = 300;
      if (agora - ultimoPiscaLed >= intervalo) {
        ultimoPiscaLed = agora;
        estadoPiscaLed = !estadoPiscaLed;
        setLeds(false, false, estadoPiscaLed);
      }
      // mantém o buzzer ativo pulsando (400 ms ligado / 400 ms desligado) até retirar o peso
      if (agora - ultimoPulsoBuzzer >= 400) {
        ultimoPulsoBuzzer = agora;
        buzzerAlertaAtivo = !buzzerAlertaAtivo;
        if (buzzerAlertaAtivo) {
          tone(pin_buzzer, 700);
        } else {
          noTone(pin_buzzer);
        }
      }
      break;

    case MODO_ESPERA:
    case MONITORANDO:
    case SOBRECARGA:
      break;
  }
}

// restaura os leds para o estado operacional mais prioritário do sistema
void restoreEstadoAtual() {
  if (WiFi.status() != WL_CONNECTED) {
    setEstadoSinalizacao(ERRO_WIFI, true);
  } else if (accessToken.length() == 0 || dispositivoId.length() == 0) {
    setEstadoSinalizacao(ERRO_API, true);
  } else if (produtoId.length() == 0) {
    setEstadoSinalizacao(MODO_ESPERA, true);
  } else if (pesoUnitario <= 0.0) {
    setEstadoSinalizacao(ERRO_API, true);
  } else if (alertaEntradaPendente) {
    setEstadoSinalizacao(ALERTA_ENTRADA, true);
  } else if (alertaReenvioPendente || dispositivoPendenteAtualizacao) {
    setEstadoSinalizacao(ERRO_API, true);
  } else if (lancamentoPendenteId.length() > 0) {
    setEstadoSinalizacao(AGUARDANDO_ENTRADA, true);
  } else if (quantidade == 0) {
    setEstadoSinalizacao(ESTOQUE_ZERADO, true);
  } else {
    setEstadoSinalizacao(MONITORANDO, true);
  }
}

// emite bipes curtos e controlados no buzzer
void tocarBipe(int frequencia, int duracaoMs, int repeticoes, int pausaMs) {
  pararBuzzerAlerta();
  for (int i = 0; i < repeticoes; i++) {
    tone(pin_buzzer, frequencia);
    delay(duracaoMs);
    noTone(pin_buzzer);
    if (i < repeticoes - 1 && pausaMs > 0) {
      delay(pausaMs);
    }
  }
}

// sinaliza visual e sonoramente a conclusão de uma movimentação de entrada
void signalEntrada() {
  pararBuzzerAlerta();
  for (int i = 0; i < 3; i++) {
    setLeds(true, false, false);
    if (i < 2) {
      tone(pin_buzzer, 1800);
    }
    delay(120);
    noTone(pin_buzzer);
    setLeds(false, false, false);
    delay(100);
  }
}

// sinaliza visual e sonoramente a conclusão de uma movimentação de saída
void signalSaida() {
  pararBuzzerAlerta();
  for (int i = 0; i < 2; i++) {
    setLeds(true, false, false);
    if (i == 0) {
      tone(pin_buzzer, 1500);
    }
    delay(120);
    noTone(pin_buzzer);
    setLeds(false, false, false);
    delay(100);
  }
}

// verifica a conexão wi-fi e executa a reconexão automática exibindo o progresso por pontos
bool checkWifi() {
  static unsigned long ultimaTentativaWifi = 0;
  static bool wifiDesconectado = false;

  if (WiFi.status() == WL_CONNECTED) {
    if (wifiDesconectado) {
      wifiDesconectado = false;
      Serial.println(" Conectado.");
      Serial.println("Endereço IP: " + WiFi.localIP().toString() + ".");
      tocarBipe(1400, 100, 1, 0);
      restoreEstadoAtual();
    }
    return true;
  }

  if (!wifiDesconectado) {
    wifiDesconectado = true;
    ultimaTentativaWifi = millis();
    Serial.println("[ERRO] Conexão Wi-Fi indisponível.");
    Serial.print("Reconectando ao Wi-Fi");
    setEstadoSinalizacao(ERRO_WIFI, true);
    tocarBipe(400, 200, 2, 100);
    WiFi.disconnect();
    WiFi.begin(SSID, PASSWORD);
  } else {
    Serial.print(".");
    if (millis() - ultimaTentativaWifi >= INTERVALO_RETENTATIVA_CONEXAO) {
      ultimaTentativaWifi = millis();
      tocarBipe(400, 200, 2, 100);
      WiFi.disconnect();
      WiFi.begin(SSID, PASSWORD);
    }
  }

  return false;
}

// executa as etapas pendentes de autenticação e carregamento inicial na api
void syncConfig() {
  setEstadoSinalizacao(INICIALIZANDO, true);

  if (accessToken.length() == 0) {
    if (!login()) {
      setEstadoSinalizacao(ERRO_API, true);
      tocarBipe(450, 250, 2, 100);
      return;
    }
    delay(300);
  }

  if (dispositivoId.length() == 0) {
    if (!getAllDispositivos()) {
      setEstadoSinalizacao(ERRO_API, true);
      tocarBipe(450, 250, 2, 100);
      return;
    }

    // se ainda não há produto no dispositivo, verifica se já existe lançamento pendente com produtoId
    if (produtoId.length() == 0) {
      String lancId, prodIdLanc, usrId, nf, obs;
      int qtdEnt = 0;
      if (getAllLancamentos(lancId, prodIdLanc, usrId, qtdEnt, nf, obs) == 1 && prodIdLanc.length() > 0) {
        produtoId = prodIdLanc;
        lancamentoPendenteId = lancId;
        Serial.println("Lançamento de entrada pendente encontrado na inicialização! Produto ID: " + produtoId + " (Qtd: " + String(qtdEnt) + ").");
      } else {
        setEstadoSinalizacao(MODO_ESPERA, true);
        return;
      }
    }
    delay(300);
  }

  if (produtoId.length() > 0 && pesoUnitario <= 0.0) {
    if (getOneProduto()) {
      peso = max(0.0f, scale.get_units(10));
      if (peso < 0.05) {
        peso = 0.0;
      }
      pesoAnterior = peso;
      ultimaVerificacaoEntradaPendente = millis();

      if (lancamentoPendenteId.length() > 0) {
        setEstadoSinalizacao(AGUARDANDO_ENTRADA, true);
      } else if (quantidade == 0) {
        setEstadoSinalizacao(ESTOQUE_ZERADO, true);
      } else {
        setEstadoSinalizacao(MONITORANDO, true);
      }
      tocarBipe(1600, 120, 2, 80);
      Serial.println("\n=== MONITORAMENTO INICIADO ===");
    } else {
      setEstadoSinalizacao(ERRO_API, true);
      tocarBipe(450, 250, 2, 100);
    }
  }
}

// verifica periodicamente vinculação de produto ou lançamento pendente enquanto está em modo de espera
void checkProduto() {
  static unsigned long ultimaVerificacao = millis();
  static bool alertaPesoSemProduto = false;

  float valor = scale.get_units(10);

  // emite alerta (vermelho piscando + buzzer contínuo, amarelo apagado) se houver peso indevido
  if (valor > 0.05) {
    if (!alertaPesoSemProduto) {
      alertaPesoSemProduto = true;
      Serial.println("[ALERTA] Peso detectado em dispositivo sem produto vinculado.");
      setEstadoSinalizacao(ALERTA_OBJETO_SEM_PRODUTO, true);
    }
  } else if (alertaPesoSemProduto) {
    // desliga o buzzer e retorna o led amarelo fixo assim que o objeto sai do prato
    alertaPesoSemProduto = false;
    Serial.println("Prato liberado. Retornando ao modo de espera.");
    setEstadoSinalizacao(MODO_ESPERA, true);
  }

  // consulta a api periodicamente para verificar vinculação no dispositivo ou lançamento de entrada pendente
  if (millis() - ultimaVerificacao >= INTERVALO_VERIFICACAO_PRODUTO) {
    ultimaVerificacao = millis();
    Serial.println("Verificando vinculação de produto ou lançamento pendente no dispositivo.");

    bool encontrouProduto = (getAllDispositivos() && produtoId.length() > 0);

    // caso o dispositivo ainda não tenha produtoId vinculado, consulta se há lançamento de entrada pendente
    if (!encontrouProduto) {
      String lancId, prodIdLanc, usrId, nf, obs;
      int qtdEnt = 0;
      if (getAllLancamentos(lancId, prodIdLanc, usrId, qtdEnt, nf, obs) == 1 && prodIdLanc.length() > 0) {
        produtoId = prodIdLanc;
        lancamentoPendenteId = lancId;
        encontrouProduto = true;
        Serial.println("Lançamento de entrada pendente detectado no modo de espera! ID: " + lancId + " | Qtd: " + String(qtdEnt) + ".");
      }
    }

    if (encontrouProduto && getOneProduto()) {
      alertaPesoSemProduto = false;
      pararBuzzerAlerta();
      pesoAnterior = peso;
      ultimaVerificacaoEntradaPendente = millis();

      if (lancamentoPendenteId.length() > 0) {
        setEstadoSinalizacao(AGUARDANDO_ENTRADA, true);
        Serial.println("Base pronta! Posicione os produtos sobre a balança para concluir a entrada.");
      } else if (quantidade == 0) {
        setEstadoSinalizacao(ESTOQUE_ZERADO, true);
      } else {
        setEstadoSinalizacao(MONITORANDO, true);
      }
      tocarBipe(1600, 120, 2, 80);
      Serial.println("\n=== MONITORAMENTO INICIADO ===");
      return;
    }

    // se continuar em alerta após a consulta http, retoma o vermelho piscando e o buzzer pulsando
    if (alertaPesoSemProduto) {
      setEstadoSinalizacao(ALERTA_OBJETO_SEM_PRODUTO, true);
    }
  }
}

// monitora as variações de peso na balança, alertas e lançamentos pendentes
void monitorScale() {
  static unsigned long inicioEstabilizacao = 0;
  static unsigned long ultimoLogEspera = 0;
  static unsigned long ultimoAlertaSobrecarga = 0;
  static bool emEstabilizacao = false;
  static bool emSobrecarga = false;

  float valor = scale.get_units(10);
  if (valor < 0.05) {
    valor = 0.0;
  }

  // bloqueia o processamento caso o peso ultrapasse o limite máximo suportado
  if (valor > pesoMaximo) {
    if (!emSobrecarga) {
      emSobrecarga = true;
      emEstabilizacao = false;
      Serial.println("[ALERTA] Peso acima do limite máximo permitido no dispositivo.");
      setEstadoSinalizacao(SOBRECARGA, true);
      tocarBipe(2400, 300, 2, 100);
      ultimoAlertaSobrecarga = millis();
    } else if (millis() - ultimoAlertaSobrecarga >= 3000) {
      ultimoAlertaSobrecarga = millis();
      tocarBipe(2400, 200, 1, 0);
    }
    return;
  } else if (emSobrecarga) {
    emSobrecarga = false;
    pesoAnterior = peso;
    Serial.println("Sobrecarga removida. Retornando ao monitoramento.");
    restoreEstadoAtual();
  }

  // se estava em alerta de peso sem lançamento e o objeto foi retirado, volta imediatamente ao normal
  if (alertaEntradaPendente && fabs(valor - peso) <= 0.05) {
    alertaEntradaPendente = false;
    alertaReenvioPendente = false;
    emEstabilizacao = false;
    pesoAnterior = valor;
    Serial.println("Peso sem lançamento removido. Retornando ao estado anterior.");
    restoreEstadoAtual();
    return;
  }

  // detecta variação relevante de peso e reinicia a contagem de estabilização
  if (fabs(valor - pesoAnterior) > 0.05) {
    bool iniciandoVariacao = !emEstabilizacao;
    pesoAnterior = valor;
    inicioEstabilizacao = millis();
    ultimoLogEspera = inicioEstabilizacao;
    emEstabilizacao = true;

    if (alertaEntradaPendente || alertaReenvioPendente) {
      alertaEntradaPendente = false;
      alertaReenvioPendente = false;
    }

    Serial.print("Peso variando: ");
    Serial.print(valor, 2);
    Serial.println(" kg. Reiniciando contagem de estabilização.");

    setEstadoSinalizacao(ESTABILIZANDO, true);
    if (iniciandoVariacao) {
      tocarBipe(1000, 70, 1, 0);
    }
    return;
  }

  // aguarda o tempo mínimo de estabilização conforme o sentido da variação
  if (emEstabilizacao) {
    float diff = valor - peso;
    unsigned long tempoNecessario = (diff > 0) ? TEMPO_ESTABILIZACAO_ENTRADA : TEMPO_ESTABILIZACAO_SAIDA;
    unsigned long tempoDecorrido = millis() - inicioEstabilizacao;

    if (tempoDecorrido >= tempoNecessario) {
      emEstabilizacao = false;

      if (fabs(diff) >= (pesoUnitario * 0.5)) {
        handlePeso(valor);
      } else {
        Serial.println("Variação ignorada por ser inferior a meia unidade do produto.");
        restoreEstadoAtual();
      }
    } else if (millis() - ultimoLogEspera >= 5000) {
      ultimoLogEspera = millis();
      Serial.println("Aguardando estabilização: " + String(tempoDecorrido / 1000) + "s / " + String(tempoNecessario / 1000) + "s.");
    }
    return;
  }

  // reconsulta periodicamente a api em caso de entrada sem lançamento prévio ou erro de comunicação
  if ((alertaEntradaPendente || alertaReenvioPendente) && (millis() - ultimaVerificacaoAlerta >= INTERVALO_REVERIFICACAO_ALERTA)) {
    ultimaVerificacaoAlerta = millis();

    if (alertaEntradaPendente) {
      Serial.println("Verificando novamente a existência de lançamento de entrada pendente.");
    } else {
      Serial.println("Reenviando a movimentação pendente para a API.");
      setEstadoSinalizacao(ERRO_API, true);
    }

    handlePeso(valor);
    return;
  }

  // quando a balança está ociosa, verifica periodicamente se foi criado um novo lançamento de entrada pendente
  if (!alertaEntradaPendente && !alertaReenvioPendente && (millis() - ultimaVerificacaoEntradaPendente >= INTERVALO_VERIFICACAO_ENTRADA)) {
    ultimaVerificacaoEntradaPendente = millis();

    // se o estoque está zerado, confere se o produto foi desvinculado na API para voltar ao modo de espera
    if (quantidade == 0 && getAllDispositivos() && produtoId.length() == 0) {
      produtoNome = "";
      unidadeMedida = "";
      pesoUnitario = 0.0;
      lancamentoPendenteId = "";
      notaFiscalAtual = "";
      setEstadoSinalizacao(MODO_ESPERA, true);
      return;
    }

    String lancId, prodIdLanc, usrId, nf, obs;
    int qtdEnt = 0;
    int resultado = getAllLancamentos(lancId, prodIdLanc, usrId, qtdEnt, nf, obs);

    if (resultado == 1) {
      if (lancId != lancamentoPendenteId) {
        lancamentoPendenteId = lancId;
        Serial.println("\n=== LANÇAMENTO DE ENTRADA PENDENTE DETECTADO ===");
        Serial.println("ID: " + lancId + " | Quantidade esperada: " + String(qtdEnt) + ".");
        Serial.println("Posicione os produtos na balança para realizar a pesagem.");
        Serial.println("================================================\n");
        tocarBipe(1600, 120, 2, 80);
      }
      setEstadoSinalizacao(AGUARDANDO_ENTRADA, false);
    } else if (resultado == 0 && lancamentoPendenteId.length() > 0) {
      lancamentoPendenteId = "";
      restoreEstadoAtual();
    }
  }
}

// processa a variação de peso estabilizada e executa o fluxo de entrada ou saída na api
void handlePeso(float pesoAtual) {
  float diff = pesoAtual - peso;

  // durante reverificação de alerta, não reacende o amarelo; nos demais casos mantém amarelo durante a chamada
  if (!alertaEntradaPendente) {
    setLeds(false, true, false);
  }

  // trata o fluxo de entrada buscando um lançamento previamente cadastrado na api
  if (diff > 0) {
    String lancamentoId = "";
    String produtoIdEntrada = "";
    String usuarioId = "";
    int quantidadeEntrada = 0;
    String notaFiscal = "";
    String observacao = "";

    Serial.println("\n=== ENTRADA DETECTADA ===");
    Serial.print("Peso adicionado: ");
    Serial.print(diff, 3);
    Serial.println(" kg.");

    int resultadoBusca = getAllLancamentos(lancamentoId, produtoIdEntrada, usuarioId, quantidadeEntrada, notaFiscal, observacao, true, true);

    if (resultadoBusca == 1) {
      float pesoTotalEntrada = diff;
      float pesoUnitarioEntrada = pesoTotalEntrada / quantidadeEntrada;

      Serial.println("Lançamento de entrada pendente encontrado. ID: " + lancamentoId + ".");
      Serial.println("Quantidade cadastrada: " + String(quantidadeEntrada) + ".");
      Serial.print("Peso unitário calculado: ");
      Serial.print(pesoUnitarioEntrada, 3);
      Serial.println(" kg.");

      if (updateLancamento(lancamentoId, usuarioId, quantidadeEntrada, notaFiscal, pesoUnitarioEntrada, pesoTotalEntrada, observacao)) {
        alertaEntradaPendente = false;
        alertaReenvioPendente = false;
        lancamentoPendenteId = "";
        notaFiscalAtual = notaFiscal;
        quantidade += quantidadeEntrada;
        peso = pesoAtual;

        signalEntrada();

        if (updateDispositivo(quantidade, peso)) {
          dispositivoPendenteAtualizacao = false;
          setEstadoSinalizacao(MONITORANDO, true);
        } else {
          dispositivoPendenteAtualizacao = true;
          ultimaTentativaDispositivo = millis();
          setEstadoSinalizacao(ERRO_API, true);
          tocarBipe(450, 200, 2, 80);
        }
      } else {
        alertaReenvioPendente = true;
        ultimaVerificacaoAlerta = millis();
        setEstadoSinalizacao(ERRO_API, true);
        tocarBipe(450, 200, 2, 80);
      }
    } else if (resultadoBusca == 0) {
      // mantém amarelo apagado, vermelho piscando e buzzer pulsando continuamente até retirar o peso ou cadastrar
      alertaEntradaPendente = true;
      alertaReenvioPendente = false;
      ultimaVerificacaoAlerta = millis();

      Serial.println("[ALERTA] Lançamento de entrada pendente não encontrado. Cadastre o lançamento na API ou retire o produto.");
      setEstadoSinalizacao(ALERTA_ENTRADA, true);
    } else {
      alertaReenvioPendente = true;
      ultimaVerificacaoAlerta = millis();

      Serial.println("[ERRO] Falha ao consultar lançamentos. Nova tentativa agendada.");
      setEstadoSinalizacao(ERRO_API, true);
      tocarBipe(450, 200, 2, 80);
    }
    Serial.println("=========================\n");
    return;
  }

  // trata o fluxo de saída calculando as unidades removidas para cadastro automático na api
  alertaEntradaPendente = false;
  int quantidadeLancamento = 0;

  if (pesoAtual <= 0.0 && quantidade > 0) {
    quantidadeLancamento = quantidade;
  } else {
    quantidadeLancamento = round(fabs(diff) / pesoUnitario);
    if (quantidade > 0 && quantidadeLancamento > quantidade) {
      quantidadeLancamento = quantidade;
    }
  }

  if (quantidadeLancamento <= 0) {
    alertaReenvioPendente = false;
    restoreEstadoAtual();
    return;
  }

  float pesoTotal = quantidadeLancamento * pesoUnitario;
  
  if (notaFiscalAtual.length() == 0) {
    getUltimaNotaFiscal();
  }

  Serial.println("\n=== SAÍDA DETECTADA ===");
  Serial.println("Produto: " + produtoNome + ".");
  Serial.println("Tipo: SAIDA.");
  Serial.println("Quantidade: " + String(quantidadeLancamento) + ".");
  if (notaFiscalAtual.length() > 0) {
    Serial.println("Nota fiscal: " + notaFiscalAtual + ".");
  }
  Serial.print("Peso total: ");
  Serial.print(pesoTotal, 3);
  Serial.println(" kg.");

  if (saveLancamento("SAIDA", quantidadeLancamento, pesoTotal)) {
    alertaReenvioPendente = false;
    quantidade = max(0, quantidade - quantidadeLancamento);
    peso = pesoAtual;

    signalSaida();

    if (updateDispositivo(quantidade, peso)) {
      dispositivoPendenteAtualizacao = false;
      if (quantidade == 0) {
        produtoId = "";
        produtoNome = "";
        unidadeMedida = "";
        pesoUnitario = 0.0;
        lancamentoPendenteId = "";
        notaFiscalAtual = "";
        tocarBipe(900, 180, 2, 100);
        setEstadoSinalizacao(MODO_ESPERA, true);
      } else {
        setEstadoSinalizacao(MONITORANDO, true);
      }
    } else {
      dispositivoPendenteAtualizacao = true;
      ultimaTentativaDispositivo = millis();
      setEstadoSinalizacao(ERRO_API, true);
      tocarBipe(450, 200, 2, 80);
    }
  } else {
    alertaReenvioPendente = true;
    ultimaVerificacaoAlerta = millis();
    setEstadoSinalizacao(ERRO_API, true);
    tocarBipe(450, 200, 2, 80);
  }
  Serial.println("=======================\n");
}

// autentica o dispositivo na api e armazena o token jwt retornado
bool login() {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/login";
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-VERSION", "v1");

  JsonDocument requestJson;
  requestJson["email"] = HTTP_EMAIL;
  requestJson["senha"] = HTTP_PASSWORD;

  String requestBody;
  serializeJson(requestJson, requestBody);

  iniciarProgresso("POST " + endpoint);
  int responseCode = http.POST(requestBody);

  if (responseCode == 200) {
    String responseBody = http.getString();

    JsonDocument responseJson;
    DeserializationError error = deserializeJson(responseJson, responseBody);

    if (error) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Falha ao interpretar o JSON da autenticação: " + String(error.c_str()) + ".");
      http.end();
      return false;
    }

    if (responseJson["accessToken"].is<const char*>()) {
      accessToken = responseJson["accessToken"].as<String>();
    }

    if (accessToken.length() == 0) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Token de autenticação ausente na resposta da API.");
      http.end();
      return false;
    }

    finalizarProgresso("Autenticado.");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("autenticar", responseCode, http);
  http.end();
  return false;
}

// consulta o dispositivo na api filtrando pelo identificador mac
bool getAllDispositivos(bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/dispositivos?identificador=" + identificador + "&page=0&size=1";
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  iniciarProgresso("GET " + endpoint);
  int responseCode = http.GET();

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return getAllDispositivos(false);
    }
    return false;
  }

  if (responseCode == 200) {
    String responseBody = http.getString();

    JsonDocument filter;
    filter["content"][0]["id"] = true;
    filter["content"][0]["produtoId"] = true;
    filter["content"][0]["pesoMaximo"] = true;
    filter["content"][0]["quantidade"] = true;
    filter["content"][0]["peso"] = true;

    JsonDocument responseJson;
    DeserializationError error = deserializeJson(responseJson, responseBody, DeserializationOption::Filter(filter));

    if (error) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Falha ao interpretar o JSON do dispositivo: " + String(error.c_str()) + ".");
      http.end();
      return false;
    }

    JsonArray content = responseJson["content"].as<JsonArray>();
    if (content.size() == 0) {
      finalizarProgresso("Não encontrado.");
      Serial.println("[ERRO] Dispositivo não encontrado na API.");
      http.end();
      return false;
    }

    JsonObject dispositivo = content[0];
    dispositivoId = lerStringJson(dispositivo["id"]);
    produtoId = lerStringJson(dispositivo["produtoId"]);
    pesoMaximo = dispositivo["pesoMaximo"] | 20.0;
    quantidade = dispositivo["quantidade"] | 0;
    peso = dispositivo["peso"] | 0.0;

    finalizarProgresso("Listado.");
    Serial.println("Dispositivo encontrado. ID: " + dispositivoId + ".");

    if (produtoId.length() == 0) {
      Serial.println("Nenhum produto vinculado ao dispositivo.");
      http.end();
      return true;
    }

    Serial.println("Produto vinculado. ID: " + produtoId + ".");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("buscar dispositivo", responseCode, http);
  http.end();
  return false;
}

// consulta os dados detalhados do produto vinculado pelo identificador
bool getOneProduto(bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/produtos/" + produtoId;
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  iniciarProgresso("GET " + endpoint);
  int responseCode = http.GET();

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return getOneProduto(false);
    }
    return false;
  }

  if (responseCode == 200) {
    String responseBody = http.getString();

    JsonDocument produtoJson;
    DeserializationError error = deserializeJson(produtoJson, responseBody);

    if (error) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Falha ao interpretar o JSON do produto: " + String(error.c_str()) + ".");
      http.end();
      return false;
    }

    produtoNome = lerStringJson(produtoJson["nome"]);
    float pesoProduto = produtoJson["peso"] | 0.0;
    unidadeMedida = lerStringJson(produtoJson["unidadeMedida"]);

    if (unidadeMedida.equalsIgnoreCase("G") || unidadeMedida.equalsIgnoreCase("GRAMA") || unidadeMedida.equalsIgnoreCase("GRAMAS")) {
      pesoUnitario = pesoProduto / 1000.0;
    } else {
      pesoUnitario = pesoProduto;
    }

    if (pesoUnitario <= 0.0) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Peso unitário do produto inválido. O valor deve ser maior que zero.");
      http.end();
      return false;
    }

    finalizarProgresso("Buscado.");
    Serial.println("Produto encontrado: " + produtoNome + ".");
    Serial.print("Peso unitário: ");
    Serial.print(pesoUnitario, 3);
    Serial.println(" kg.");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("buscar produto", responseCode, http);

  if (responseCode == 404) {
    dispositivoId = "";
    produtoId = "";
  }

  http.end();
  return false;
}

// consulta o lançamento de entrada mais recente do dispositivo (1 = pendente encontrado, 0 = nenhum, -1 = erro)
int getAllLancamentos(String &lancamentoId, String &produtoIdEntrada, String &usuarioId, int &quantidadeEntrada, String &notaFiscal, String &observacao, bool tentarRenovar, bool logIgnorado) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/lancamentos?dispositivoId=" + dispositivoId + "&tipo=ENTRADA&page=0&size=1&sort=criadoEm,DESC";
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  iniciarProgresso("GET " + endpoint);
  int responseCode = http.GET();

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return getAllLancamentos(lancamentoId, produtoIdEntrada, usuarioId, quantidadeEntrada, notaFiscal, observacao, false, logIgnorado);
    }
    return -1;
  }

  if (responseCode == 200) {
    String responseBody = http.getString();

    JsonDocument filter;
    filter["content"][0]["id"] = true;
    filter["content"][0]["produtoId"] = true;
    filter["content"][0]["usuarioId"] = true;
    filter["content"][0]["quantidade"] = true;
    filter["content"][0]["notaFiscal"] = true;
    filter["content"][0]["pesoTotal"] = true;
    filter["content"][0]["observacao"] = true;

    JsonDocument responseJson;
    DeserializationError error = deserializeJson(responseJson, responseBody, DeserializationOption::Filter(filter));

    if (error) {
      finalizarProgresso("Falhou.");
      Serial.println("[ERRO] Falha ao interpretar o JSON dos lançamentos: " + String(error.c_str()) + ".");
      http.end();
      return -1;
    }

    finalizarProgresso("Listado.");

    JsonArray content = responseJson["content"].as<JsonArray>();
    if (content.size() == 0) {
      http.end();
      return 0;
    }

    JsonObject lancamento = content[0];
    float pesoTotalExistente = lancamento["pesoTotal"] | 0.0;

    if (pesoTotalExistente > 0.0) {
      if (logIgnorado) {
        Serial.println("[INFO] Último lançamento de entrada encontrado já possui pesoTotal (" + String(pesoTotalExistente, 3) + " kg). Cadastre a entrada com pesoTotal vazio/zerado.");
      }
      http.end();
      return 0;
    }

    lancamentoId = lerStringJson(lancamento["id"]);
    produtoIdEntrada = lerStringJson(lancamento["produtoId"]);
    usuarioId = lerStringJson(lancamento["usuarioId"]);
    quantidadeEntrada = lancamento["quantidade"] | 0;
    notaFiscal = lerStringJson(lancamento["notaFiscal"]);
    observacao = lerStringJson(lancamento["observacao"]);

    http.end();
    return (lancamentoId.length() > 0 && quantidadeEntrada > 0) ? 1 : 0;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("buscar lançamentos", responseCode, http);
  http.end();
  return -1;
}

// atualiza o lançamento de entrada existente com o peso unitário e o peso total medidos
bool updateLancamento(String lancamentoId, String usuarioId, int quantidadeEntrada, String notaFiscal, float pesoUnitarioEntrada, float pesoTotalEntrada, String observacao, bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/lancamentos/" + lancamentoId;
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  JsonDocument lancamentoJson;
  if (EMPRESA_ID.length() > 0) {
    lancamentoJson["empresaId"] = EMPRESA_ID;
  }
  lancamentoJson["produtoId"] = produtoId;
  lancamentoJson["dispositivoId"] = dispositivoId;
  if (usuarioId.length() > 0) {
    lancamentoJson["usuarioId"] = usuarioId;
  }
  lancamentoJson["tipo"] = "ENTRADA";
  lancamentoJson["quantidade"] = quantidadeEntrada;
  if (notaFiscal.length() > 0) {
    lancamentoJson["notaFiscal"] = notaFiscal;
  }
  lancamentoJson["pesoUnitario"] = serialized(String(pesoUnitarioEntrada, 3));
  lancamentoJson["pesoTotal"] = serialized(String(pesoTotalEntrada, 3));
  lancamentoJson["observacao"] = (observacao.length() > 0) ? observacao : "Pesagem de entrada concluída via dispositivo IoT (" + identificador + ").";

  String requestBody;
  serializeJson(lancamentoJson, requestBody);

  iniciarProgresso("PUT " + endpoint);
  int responseCode = http.PUT(requestBody);

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return updateLancamento(lancamentoId, usuarioId, quantidadeEntrada, notaFiscal, pesoUnitarioEntrada, pesoTotalEntrada, observacao, false);
    }
    return false;
  }

  if (responseCode == 200) {
    finalizarProgresso("Atualizado.");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("atualizar lançamento", responseCode, http);
  http.end();
  return false;
}

// cadastra automaticamente um novo lançamento de saída na api
bool saveLancamento(String tipo, int quantidadeLancamento, float pesoTotal, bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/lancamentos";
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  JsonDocument lancamentoJson;
  if (EMPRESA_ID.length() > 0) {
    lancamentoJson["empresaId"] = EMPRESA_ID;
  }
  lancamentoJson["produtoId"] = produtoId;
  lancamentoJson["dispositivoId"] = dispositivoId;
  lancamentoJson["tipo"] = tipo;
  lancamentoJson["quantidade"] = quantidadeLancamento;
  if (notaFiscalAtual.length() > 0) {
    lancamentoJson["notaFiscal"] = notaFiscalAtual;
  }
  lancamentoJson["pesoUnitario"] = serialized(String(pesoUnitario, 3));
  lancamentoJson["pesoTotal"] = serialized(String(pesoTotal, 3));
  lancamentoJson["observacao"] = "Lançamento automático via dispositivo IoT (" + identificador + ").";

  String requestBody;
  serializeJson(lancamentoJson, requestBody);

  iniciarProgresso("POST " + endpoint);
  int responseCode = http.POST(requestBody);

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return saveLancamento(tipo, quantidadeLancamento, pesoTotal, false);
    }
    return false;
  }

  if (responseCode == 201 || responseCode == 200) {
    finalizarProgresso("Cadastrado.");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("cadastrar lançamento", responseCode, http);
  http.end();
  return false;
}

// atualiza a quantidade e o peso registrados para o dispositivo na api
bool updateDispositivo(int novaQuantidade, float novoPeso, bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/dispositivos/" + dispositivoId;
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  JsonDocument dispositivoJson;
  if (EMPRESA_ID.length() > 0) {
    dispositivoJson["empresaId"] = EMPRESA_ID;
  }
  if (novaQuantidade == 0 || produtoId.length() == 0) {
    dispositivoJson["produtoId"] = nullptr;
  } else {
    dispositivoJson["produtoId"] = produtoId;
  }
  dispositivoJson["identificador"] = identificador;
  dispositivoJson["pesoMaximo"] = serialized(String(pesoMaximo, 2));
  dispositivoJson["quantidade"] = novaQuantidade;
  dispositivoJson["peso"] = serialized(String(novoPeso, 3));

  String requestBody;
  serializeJson(dispositivoJson, requestBody);

  iniciarProgresso("PUT " + endpoint);
  int responseCode = http.PUT(requestBody);

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return updateDispositivo(novaQuantidade, novoPeso, false);
    }
    return false;
  }

  if (responseCode == 200) {
    finalizarProgresso("Atualizado.");
    Serial.println("Quantidade atual do dispositivo: " + String(novaQuantidade) + ".");
    http.end();
    return true;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("atualizar dispositivo", responseCode, http);
  http.end();
  return false;
}

// busca a nota fiscal da última entrada do produto atual no dispositivo (fallback após reinício)
bool getUltimaNotaFiscal(bool tentarRenovar) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setConnectTimeout(60000);
  http.setTimeout(60000);

  String endpoint = "/lancamentos?dispositivoId=" + dispositivoId + "&tipo=ENTRADA&page=0&size=1&sort=criadoEm,DESC";
  String url = BASE_URL + endpoint;

  http.begin(client, url);
  http.addHeader("X-API-VERSION", "v1");
  http.addHeader("Authorization", "Bearer " + accessToken);

  iniciarProgresso("GET " + endpoint);
  int responseCode = http.GET();

  if (responseCode == 401 && tentarRenovar) {
    finalizarProgresso("Expirado.");
    Serial.println("[ALERTA] Token expirado. Realizando nova autenticação.");
    http.end();
    if (login()) {
      return getUltimaNotaFiscal(false);
    }
    return false;
  }

  if (responseCode == 200) {
    String responseBody = http.getString();

    JsonDocument filter;
    filter["content"][0]["produtoId"] = true;
    filter["content"][0]["notaFiscal"] = true;

    JsonDocument responseJson;
    DeserializationError error = deserializeJson(responseJson, responseBody, DeserializationOption::Filter(filter));

    if (error) {
      finalizarProgresso("Falhou.");
      http.end();
      return false;
    }

    finalizarProgresso("Consultado.");

    JsonArray content = responseJson["content"].as<JsonArray>();
    if (content.size() > 0) {
      JsonObject lancamento = content[0];
      String prodIdLanc = lerStringJson(lancamento["produtoId"]);
      if (prodIdLanc.length() == 0 || prodIdLanc == produtoId) {
        notaFiscalAtual = lerStringJson(lancamento["notaFiscal"]);
      }
    }

    http.end();
    return notaFiscalAtual.length() > 0;
  }

  finalizarProgresso("Falhou.");
  registrarErroApi("buscar nota fiscal da entrada", responseCode, http);
  http.end();
  return false;
}