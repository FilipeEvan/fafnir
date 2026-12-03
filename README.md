# Fafnir

Sistema de controle de estoque automatizado para pequenos comércios e almoxarifados, composto por uma API REST multi-tenant, firmware embarcado para bases físicas inteligentes com célula de carga (IoT) e integração operacional via Google Planilhas.

Este repositório reúne o código fonte da solução desenvolvida como Trabalho de Conclusão de Curso (Universidade de Marília, 2026) por Amanda Acosta de Andrade e Filipe Evangelista Avila.

### Documentações complementares

- [Documentação completa do TCC](https://docs.google.com/document/d/1i288wnSXUclBJaxkvKaw8Ju_li9Y2lG8dbw29o90T0Q/edit?usp=sharing) (inclui fluxograma de operação, diagrama DER, arquitetura, montagem do protótipo IoT e plano de negócios)
- [Documentação interativa da API (Swagger / OpenAPI)](https://fafnir-1dkf.onrender.com/swagger-ui/index.html)

## Arquitetura e stack

A solução segue o estilo arquitetural [REST](https://restfulapi.net/), com isolamento lógico de dados em modelo [multi-tenant](https://learn.microsoft.com/pt-br/azure/architecture/guide/multitenant/overview), permitindo que diferentes empresas compartilhem a mesma instância de aplicação e banco de dados mantendo seus registros isolados. A autenticação é [stateless com JWT](https://jwt.io/introduction), utilizando controle de acesso baseado nos perfis `ADMINISTRADOR`, `EDITOR` e `LEITOR`, além de versionamento de rotas via cabeçalho HTTP (`X-API-VERSION: v1`).

Internamente, a API organiza o código em arquitetura em camadas:

- **Controllers:** recebem e validam as requisições HTTP dos clientes.
- **Services:** concentram as regras de negócio, validações e isolamento por empresa.
- **Repositories:** abstraem o acesso e a persistência de dados.
- **Models e DTOs:** representam as entidades relacionais (`empresas`, `usuarios`, `produtos`, `dispositivos` e `lancamentos`) e os contratos de entrada e saída.

O ecossistema integra três camadas desacopladas:

1. **Back-end (API REST):** centraliza persistência, autenticação e regras de negócio.
2. **Firmware IoT (`firmware/fafnir/fafnir.ino`):** executado em ESP32 com célula de carga _single point_ de 20 kg, conversor HX711, LEDs e buzzer, comunicando via HTTPS por _polling_ periódico e enviando variações de peso estabilizadas.
3. **Interface operacional (Google Planilhas + Apps Script):** atua como cliente desacoplado da API via `UrlFetchApp` para login, cadastro de produtos, registro de entradas e consulta ao histórico, podendo ser substituída ou complementada por ERPs de terceiros.

### Stack e dependências

As versões exatas das dependências constam nos arquivos de configuração de cada módulo, evitando duplicidade na documentação.

- **Back-end:** [Java](https://www.oracle.com/br/java/) (versão 21+), [Spring Boot](https://spring.io/projects/spring-boot) (versão 4), [PostgreSQL](https://www.postgresql.org/) e [Docker](https://www.docker.com/). Dependências completas em [`pom.xml`](pom.xml).
- **Documentação de contratos:** [Springdoc OpenAPI / Swagger](https://springdoc.org/) (`/v3/api-docs`).
- **Firmware IoT:** C++ no ecossistema [Arduino](https://www.arduino.cc/) para [ESP32](https://www.espressif.com/), utilizando as bibliotecas `HX711`, `WiFi`, `WiFiClientSecure`, `HTTPClient`, `ArduinoJson` e `math.h`. Declaração completa em [`firmware/fafnir/fafnir.ino`](firmware/fafnir/fafnir.ino).
- **Integração em planilha:** [Google Planilhas](https://www.google.com/sheets/about/) e [Google Apps Script](https://developers.google.com/apps-script/overview) (JavaScript).

## Acesso e execução do código

### Pré-requisitos

- Git, JDK (conforme `pom.xml`) e Maven (ou wrapper `./mvnw`)
- PostgreSQL em execução local ou [Docker](https://docs.docker.com/get-docker/)
- [Arduino IDE](https://www.arduino.cc/en/software) com suporte a placas ESP32 (para compilar e gravar o firmware)

### 1. Clonar o repositório

```bash
git clone [https://github.com/FilipeEvan/fafnir.git](https://github.com/FilipeEvan/fafnir.git)
cd fafnir
```

### 2. Configurar variáveis de ambiente da API

Configure as variáveis esperadas em [`src/main/resources/application.properties`](src/main/resources/application.properties) antes de iniciar o servidor (ajuste os nomes conforme o seu arquivo de propriedades):

```env
SPRING_DATASOURCE_URL=jdbc:postgresql://localhost:5432/fafnir
SPRING_DATASOURCE_USERNAME=seu_usuario
SPRING_DATASOURCE_PASSWORD=sua_senha
JWT_PRIVATE_KEY=caminho_ou_chave_privada
JWT_PUBLIC_KEY=caminho_ou_chave_publica
ADMIN_PASSWORD=sua_senha_administrador
```

### 3. Executar a API localmente

**Com Maven:**

```bash
./mvnw spring-boot:run
```

**Com Docker:**

```bash
docker build -t fafnir-api .
docker run -p 8080:8080 --env-file .env fafnir-api
```

Após subir a aplicação, o servidor local responderá em `http://localhost:8080`.

### 4. Configurar e gravar o firmware na ESP32

1. Abra [`firmware/fafnir/fafnir.ino`](firmware/fafnir/fafnir.ino) na Arduino IDE.
2. Instale as bibliotecas `HX711` e `ArduinoJson` pelo Gerenciador de Bibliotecas.
3. Preencha as constantes `SSID`, `PASSWORD`, `BASE_URL`, `HTTP_EMAIL` e `HTTP_PASSWORD` com as credenciais do ambiente de teste.
4. Selecione a placa ESP32, conecte via USB, compile e faça o upload.
5. Abra o Monitor Serial em `115200 baud` para acompanhar a tara inicial, a captura do MAC Address e a conexão com a API.

### 5. Configurar a integração no Google Planilhas

1. Crie a planilha com as abas `Login`, `Produtos`, `Entrada` e `Histórico`.
2. Em **Extensões > Apps Script**, adicione os módulos de script do projeto.
3. Configure a URL base da API acessível via HTTPS e a versão `v1` no módulo de configuração centralizada.

## Alterações, testes e validações

### Padrão de alterações

As alterações no repositório seguem o fluxo de branches do Git com commits no padrão [Conventional Commits](https://www.conventionalcommits.org/pt-br/) (por exemplo, `feat(firmware): ...`, `fix(api): ...`) e revisão via Pull Request antes da integração à branch principal.

### Testes automatizados e build

Para validar a compilação e executar a suíte de testes do back-end:

```bash
./mvnw clean test
```

Para validar alterações de circuito e lógica do firmware antes de gravar no protótipo físico, utiliza-se o simulador [Wokwi](https://wokwi.com/).

### Validação manual dos endpoints e autenticação

A visualização e o teste interativo de todos os contratos da API estão disponíveis via Swagger UI:

- **Ambiente local:** `http://localhost:8080/swagger-ui.html`
- **Ambiente publicado (Render):** `https://fafnir-1dkf.onrender.com/swagger-ui.html`
- **Especificação OpenAPI (JSON):** `/v3/api-docs`

Para testar rotas protegidas:

1. Envie `POST /login` com o cabeçalho `X-API-VERSION: v1` e um usuário válido cadastrado.
2. Informe o `accessToken` retornado no botão **Authorize** do Swagger (ou no cabeçalho `Authorization: Bearer <token>`).
3. Respeite as permissões por perfil:
   - `ADMINISTRADOR`: acesso integral, incluindo o recurso `/empresas`.
   - `EDITOR`: leitura e escrita em `/usuarios`, `/produtos`, `/dispositivos` e `/lancamentos`.
   - `LEITOR`: apenas operações de consulta (`GET`) em `/usuarios`, `/produtos`, `/dispositivos` e `/lancamentos`.

## Atualização e monitoramento

### Fluxo de atualização (Deploy)

- **API (Render):** a aplicação é empacotada via [`Dockerfile`](Dockerfile) e publicada na plataforma em nuvem [Render](https://render.com/) sob protocolo HTTPS. Novas versões são implantadas após a mesclagem das alterações aprovadas na branch principal.
- **Firmware (ESP32):** novas versões do sketch `firmware/fafnir/fafnir.ino` são gravadas localmente via Arduino IDE.
- **Planilha (Apps Script):** atualizações nos scripts são salvas diretamente no editor do Google Apps Script da planilha vinculada.

### Monitoramento e diagnóstico de problemas

- **API em nuvem:** os logs de inicialização, requisições HTTP e exceções da aplicação ficam disponíveis no painel do serviço no Render. Em planos gratuitos, a primeira requisição após inatividade pode apresentar latência maior devido ao _cold start_.
- **Base física (ESP32):** o diagnóstico operacional ocorre pelo Monitor Serial (`115200 baud`), que registra cada requisição HTTP, erros retornados pela API e mudanças de estado, complementado pelos indicadores audiovisuais na própria base (LED amarelo fixo em modo de espera, verde em monitoramento, verde piscando aguardando entrada e vermelho com buzzer em alertas ou falhas de conexão).
- **Planilha (Google Apps Script):** falhas de validação (`400`), expiração de sessão com renovação automática (`401`), permissão (`403`), recurso inexistente (`404`) ou instabilidade do servidor (`5xx`) são exibidas em alertas orientativos ao operador, com logs técnicos acessíveis no painel de execuções do Apps Script.
