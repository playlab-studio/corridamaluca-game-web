# AGENTS.md — Corrida Maluca

Guia para agentes de código (Claude Code, Codex, Cursor, Copilot…) e para quem trabalha no repositório.
Este é o arquivo **canônico**: regras de projeto ficam aqui. O `CLAUDE.md` só importa este e acrescenta o que é específico do Claude Code.

## O que é

Corrida de kart antigravidade em **Three.js r187**, com pistas que fazem loop, espiral e trechos de cabeça pra baixo, e modo **online com salas por código** (até 8 jogadores).

- **Sem build:** são ES modules servidos direto. `index.html` carrega `three.min.js` via importmap (`"three": "./three.min.js"`).
- **Servidor:** Node ≥ 18 com uma única dependência (`ws`). Serve os arquivos estáticos e faz o *relay* das salas. **Não simula física.**
- **Idioma:** UI, comentários e mensagens em **português do Brasil**. Mantenha assim.

## Comandos

| Comando | O que faz |
|---|---|
| `npm start` | Sobe em http://localhost:8000 **só com o modo solo**. Em dev os arquivos são relidos a cada request, então é só editar e dar F5. |
| `ONLINE_ENABLED=true npm start` | Libera as salas online. Sem a variável (ou com qualquer valor que não seja `true`/`1`), o servidor recusa o WebSocket e o menu esconde o bloco online. |
| `npm run dev` | Igual ao `start`, mas reinicia o processo quando o `server.js` muda. |
| `npm run check` | `node --check` em todos os `.js`/`.mjs` (sintaxe). |
| `npm run validate:tracks` | Valida as pistas: schema, fechamento, orientação, raio mínimo e auto-colisão. |
| `npm test` | Testes do protocolo WebSocket (`node:test`), que sobem o servidor de verdade numa porta livre. |
| `npm run ci` | `check` + `validate:tracks` + `test`. É o mesmo que roda no GitHub Actions. |
| `ONLINE_ENABLED=true SIM_LAG_MS=120 npm start` | Simula 120 ms de latência (±10% de jitter) em cada envio do servidor. |
| `ONLINE_ENABLED=true SIM_LAG_MS=10 SIM_JITTER_MS=40 SIM_STALL_MS=200 npm start` | Simula Wi-Fi ruim: jitter aleatório de até 40 ms e, em ~1 de cada 90 envios, uma travada de 200 ms. A entrega é em ordem (como TCP), então os pacotes chegam em rajada. |
| `docker compose -f docker/compose.yaml up -d --build` | Produção em container (node:22-alpine, usuário `node`, FS só leitura, sem capabilities, HEALTHCHECK em `/healthz`). |
| `docker compose -f docker/compose.yaml --profile dev up dev` | Dev em container na porta 8001, com o código montado do host (edita e dá F5). |
| `docker compose -f docker/compose.yaml --profile test run --rm test` | Roda o `npm run ci` dentro da imagem (estágio `test`). |

**Antes de dizer que terminou:** rode `npm run ci`. Se a mudança for visual ou de gameplay, abra o jogo no navegador também (veja *Testes*).

## Mapa do código

| Arquivo | Papel |
|---|---|
| `game.js` (~2000 linhas) | O jogo inteiro: render, física dos karts, IA, itens, HUD, menus, lobby e netcode do cliente. É organizado em seções `// ====`. |
| `track.js` | Gerador procedural da pista: uma "tartaruga 3D" com quatérnios; fecha o circuito sozinho ajustando 2 retas. |
| `tracks.js` | Dados das pistas: `TRACKS[] = {id, icon, name, desc, theme, segs, pads, boxes}`. |
| `karts.js` | Modelos de kart (`KART_MODELS`: Hot Rod, Raio, Buggy, Fórmula) e `buildKart(model, cor, detalhe)`. As peças são fundidas por acabamento (gloss/matte/glow, com cor por vértice e materiais compartilhados), dando cerca de 10 draw calls por kart. |
| `net.js` | Cliente WebSocket, ping e sincronização de relógio (offset tirado da amostra de menor RTT entre as últimas 12). |
| `server.js` | Servidor HTTP com whitelist de estáticos, `/healthz` e WS em `/ws`: salas, host, validação e rate limit. |
| `index.html` | Markup e CSS do menu, do lobby e do HUD. |
| `three.min.js` | Three.js r187 *vendorizado*. **Não edite.** Para atualizar, troque o arquivo inteiro e teste todas as pistas. |
| `tools/` | `validate-tracks.mjs` e `three-node.mjs` (loader que faz `import 'three'` funcionar no Node). |
| `tests/` | `protocol.test.mjs` e `online-flag.test.mjs`. |
| `docker/` | `Dockerfile` multi-stage (`deps`, `test`, `runtime`), `Dockerfile.dockerignore` e `compose.yaml` (serviços `app`, `dev` e `test`). O contexto de build é a raiz do repositório. |
| `window.__game` | Gancho de debug no browser: `renderer`, `scene`, `step`, `sim(seg)`, `karts`, `player`, `state`, `online`, `loadTrack`, `debugCam`… Use em testes automatizados. |

## Invariantes — não quebre

### Física e espaço da pista

- O kart vive em **coordenadas da pista**:
  - `s` = metros ao longo da pista;
  - `d` = deslocamento lateral;
  - `psi` = heading relativo à pista;
  - `h` = altura do pulo.

  A posição no mundo sai de `frameAt(s)`. **Nunca** simule o kart em XYZ do mundo: é isso que faz loop e trecho invertido funcionarem.
- **Timestep fixo:**
  - o `dt` do frame é limitado a 0.1 s e dividido em sub-passos de no máximo 1/60 s;
  - lógica nova de gameplay vai dentro de `step(dt)`, não no `frame()`;
  - o `frame()` só cuida de render, câmera, HUD e animações cosméticas.

  Motivo: com FPS baixo o jogo não pode virar câmera lenta, senão no online quem tem PC fraco anda mais devagar.

### Netcode (modelo cliente-autoritativo)

- **Cada cliente simula o próprio kart.** O input é aplicado na hora e não há rollback. Não coloque o input do jogador local atrás da rede.
- **Karts remotos:**
  - snapshots a 30 Hz (`SNAP_HZ`) carimbados com `simClock`: o relógio do servidor **no instante simulado** (timestamp do rAF + offset), não o `net.now()` da hora do envio. Na chegada, a idade também é medida contra `simClock`, e pode ser negativa (aí o `advanceNet` volta no tempo). Misturar os dois relógios dá um erro aleatório de até 1 frame × velocidade em todo pacote, que é exatamente o "tranco" que se vê na LAN;
  - *dead reckoning* em espaço de pista com `psi` constante, por até `NET_HOLD` = 0.8 s. Depois de `NET_FOLLOW` = 0.35 s sem pacote, o `psi` decai para 0 (segue a pista). Só congela se a conexão sumir;
  - snapshot com `ts` ≤ o último aplicado daquele kart é descartado (chegou fora de ordem);
  - dentro do `step`, use `stepClock` (instante do sub-passo no relógio do servidor) para `worldT`, `raceTime` e carimbos, não `net.now()`;
  - o erro é corrigido por uma **mola criticamente amortecida** (`NET_W` = 10/s, some em ~0.4 s), mantendo a velocidade do erro entre pacotes para a velocidade desenhada não dar degrau. Teleporte só se o erro passar de 30 m (longitudinal) ou 12 m (lateral);
  - o offset do relógio (`net.js`) **desliza** até o alvo a 50 ms/s (`offsetAt`), em vez de saltar quando a amostra de menor RTT muda. Salta direto só nas 5 primeiras amostras ou com diferença > 250 ms;
  - diagnóstico: **F3** ou `?netdebug` na URL mostra fps, pior frame, ping, ajuste de relógio pendente, pacotes/s, maior buraco entre pacotes e correção média.
- **Formato do snapshot (posicional, não mude a ordem sem atualizar `snapOf` e `onSnapshot` juntos):**
  `[id, s, d, psi, v, y, drift, driftCharge, boost, spin, steerVis, prog, finishTime|-1]`
  (`y` = altura total sobre a pista: pulinho + rampa + voo do salto; negativa quando o kart cai no vão)
- **Autoridade dos eventos:**
  - quem decide o acerto é a **vítima**;
  - orbe × óleo é decidido pelo **dono do projétil**;
  - o **host** simula os bots e, se o host sair, os bots migram para o novo host.
- **Online é opt-in (`ONLINE_ENABLED`):**
  - só `true`/`1` (sem diferenciar maiúsculas) ligam; o padrão é desligado;
  - desligado, o `WebSocketServer` nem é criado e todo upgrade leva 403;
  - o cliente lê `GET /config.json` (`{online}`, CORS aberto por causa do `?server=`) e só então mostra o `#onlineBox`. Falha no fetch = modo solo;
  - o `/healthz` também informa `online`.
- **O servidor é burro de propósito, mas desconfiado:**
  - `st` só é repassado se cada `id` for o do próprio remetente (ou, para o host, um id de `room.botIds`). Isso é o anti-spoof;
  - com a corrida andando, `st` de quem não está em `room.humans` (entrou depois da largada) é descartado, porque ele pode ter herdado o `id` de um bot;
  - `ev` (orbe, óleo, caixa, estouro, acerto) passa por `cleanEv`: tipo de evento numa lista fechada, números finitos e dentro da faixa, ids de objeto `/^[0-7]\.\d+$/`, e dono do projétil ou vítima do acerto = o próprio remetente (ou um bot, se for o host). Repassa uma **cópia limpa**, nunca o objeto recebido. Evento novo precisa de um `case` lá e de um teste;
  - `opts` e `start` são aceitos só do host;
  - `kart` (modelo) e `color` (índice 0–7 no `ROSTER`) são de cada conexão:
    - o servidor guarda `c.kart`/`c.color`, manda em `room.players[]` e monta o `cfg.karts`/`cfg.colors` do `start` sozinho, ignorando o que o host mandar;
    - **cor é exclusiva na sala:** no `create`/`join` vale a pedida se estiver livre, senão a primeira livre; `{t:'color'}` para uma cor ocupada é ignorado (quem pediu primeiro leva);
    - os bots ficam com as cores que nenhum humano pegou e levam o nome e o modelo do piloto dessa cor (`ROSTER[cor].name/.kart`);
    - trocas seguidas viram um único `room` a cada 150 ms;
  - o `id` do kart é a vaga na sala, não a cor. Para pintar, use `k.color`/`k.colorIdx` (nunca `ROSTER[k.id]`);
  - `track` precisa casar com `/^[a-z0-9_-]{1,24}$/`, e `cc` precisa estar em `[100,150,200]`;
  - payload máximo de 16 KB e 200 mensagens/s por conexão;
  - heartbeat de 10 s, `TCP_NODELAY` ligado e `perMessageDeflate` desligado (latência acima de banda).
- Mensagem nova no protocolo exige três coisas: validação no `server.js`, handler no `game.js` e **teste em `tests/protocol.test.mjs`**.

### Pistas (`tracks.js` + `track.js`)

- **Rotações:** o `yaw` é pré-multiplicado (eixo Y do mundo); `pitch` e `roll` são pós-multiplicados (eixos locais).
- **Nunca use `pitch` e `roll` no mesmo segmento.** Eles não comutam e a orientação final não fecha. Separe em dois segmentos.
- **Exatamente 2 segmentos `adjust: true`**, em direções **não paralelas**: eles resolvem um sistema 2×2 em x,z. Se o resultado der comprimento negativo ou pequeno, o layout está errado. Reorganize (pense num retângulo anti-horário).
- **Orientação tem que fechar:**
  - a soma dos `yaw` deve ser múltipla de 360;
  - `roll` e `pitch` devem voltar a 0;
  - lembre que um Immelmann (pitch 180 + roll 180) equivale a yaw 180.
- **Loop:** precisa de `shift` lateral (cerca de −44 a −100) para não bater nele mesmo.
- **Limites cobrados pelo `npm run validate:tracks` (o hook roda isso sozinho):**
  - raio mínimo ≥ 60 m;
  - separação ≥ 30 m entre trechos não vizinhos;
  - orientação final < 0.5°;
  - erro de fechamento < 40 m.
- Hoje uma volta leva cerca de 66 s na pista original e 80–88 s nas novas. Mire em **60–90 s por volta** (4–5,5 km).
- Pads e caixas aceitam metros (`1200`), `{tag, nth, off}` ou `{seg, off}`. Prefira `tag`, porque sobrevive a mudanças de comprimento.
- **Saltos** (`jumps: [{tag, off, ramp, gap, land, h, pad, padD}]`): rampa de subida → **vão sem pista** → rampa de pouso.
  - A física é calibrada para só atravessar quem chega na borda a **110% da velocidade máxima** (`JUMP_NEED`), ou seja, com boost. A gravidade do salto (`jumpG`) é derivada do `gap` e do `cc`, então vale em 100/150/200cc.
  - Cada salto cria sozinho um pad largo e forte (`boost` de 1.6 s) a `pad` m da borda. Quem cai volta antes desse pad.
  - Cada salto precisa de uma reta plana e em pé do respawn até o fim do pouso, mais espaço para quem voa com boost (cerca de 1,46 × `gap`). Não pode haver caixa no vão. O validador cobra tudo isso.
  - O chão é dado por `groundAt(s)` (0, altura da rampa, ou `NaN` no vão). Use essa função e nunca assuma chão em 0.
- **Obstáculos** (`obstacles: [{tag, off, d, kind, w, len, h, amp, period, phase}]`):
  - `kind: 'rock'` é fixo; `'magma'` vai e volta lateralmente (`amp` metros para cada lado, `period` em segundos).
  - A posição é **função pura do relógio** (`obstD(o, worldT)`, com `worldT` = relógio do servidor no online). Por isso não existe mensagem de rede para obstáculos. Mantenha assim: nada de aleatório nem estado no movimento.
  - A colisão segue o padrão do resto: só o cliente que simula o kart resolve.
  - O validador exige que sempre sobre um lado livre para o kart passar.
- **Tema:**
  - as chaves obrigatórias estão em `THEME_KEYS` no validador;
  - `centerpiece` ∈ `tower | volcano | crystal`;
  - peça central nova precisa de um `case` em `buildCenterpiece` **e** de entrada no `CENTERPIECES` do validador.

### Segurança (DevSecOps)

- **Nomes de jogador e qualquer texto vindo da rede vão para o DOM só via `textContent`** ou `createElement`. Nunca use `innerHTML` com dado remoto. O servidor também limpa (`cleanName`), mas defesa em profundidade.
- **Whitelist de estáticos no `server.js`:**
  - arquivo novo do cliente precisa entrar na lista `FILES` **e** no `COPY` do estágio `runtime` do `docker/Dockerfile`;
  - não troque a whitelist por `express.static` ou por um diretório inteiro.
- **Toda entrada do cliente é hostil:** valide tipo, faixa e tamanho no servidor e caia num padrão seguro em vez de lançar exceção.
- **Sem segredos no repositório.** Configuração vai por variável de ambiente (`PORT`, `NODE_ENV`, `ONLINE_ENABLED`, `SIM_LAG_MS`, `SIM_JITTER_MS`, `SIM_STALL_MS`).
- **Dependências:** mantenha o runtime mínimo (só `ws`). Dependência nova pede justificativa, e as de teste/CI vão em `devDependencies` (o Docker usa `npm ci --omit=dev`).

## Performance web — regras do projeto

As metas são **60 fps estáveis num notebook com GPU integrada** e **≤ 150 draw calls** por frame. Meça com `renderer.info.render.calls` / `.triangles` no console ou com um trace do DevTools.

### Loop quente (`step`, `frame`, `placeAll`, `updateParticles`)

1. **Zero alocação por frame:**
   - nada de `new THREE.Vector3()`, `.clone()`, arrays/objetos literais, closures ou `map`/`filter` dentro do loop;
   - reuse os temporários de módulo (`_v1`, `_v2`, `_v3`, `_m4`, `FT`, `camPos`…) ou crie os seus no topo da seção;
   - GC no meio da corrida aparece como *stutter*.
2. **`frameAt(s)` é o caminho mais quente.** Mantenha-o O(1), com índice direto em `Float32Array`; nada de busca.
3. **Partículas:** use o pool circular fixo (`PMAX = 600`, `spawn()` e `Float32Array`). Não crie `Mesh` nem `Sprite` por efeito.
4. **DOM/HUD:**
   - só escreva no DOM quando o valor mudar;
   - nunca leia layout (`offsetWidth`, `getBoundingClientRect`) dentro do frame;
   - prefira `transform` e `opacity` em CSS.
5. **Rede:**
   - snapshot é array posicional, não objeto, com números arredondados;
   - não aumente o `SNAP_HZ` sem medir banda × 8 jogadores;
   - mensagens de evento devem ser raras e pequenas.

### Cena e GPU

6. **Objetos repetidos:**
   - use `InstancedMesh` (já é assim em árvores e nuvens);
   - para estático com o mesmo material, junte a geometria em vez de criar N meshes.
7. **Materiais:**
   - compartilhe materiais e geometrias;
   - recursos usados por todas as pistas entram no `SHARED` (`padMat`, `checkerMat`, `ringGeo`, `boxGeo`, `boxMat`) para não serem descartados.
8. **Troca de pista:**
   - `disposeWorld()` precisa liberar geometria, material e textura de tudo que é específico da pista;
   - um vazamento aparece como `renderer.info.memory.geometries` / `.textures` crescendo a cada troca. Teste trocando de pista 5×.
9. **Sem recompilar shader no meio da partida:**
   - não troque `defines`, nem o número de luzes, nem `fog` on/off em tempo de jogo;
   - mude `uniforms` (como o céu faz com `time`).
10. **Resolução:**
    - o `setPixelRatio` é limitado a 1.5 no desktop e 1.25 no touch;
    - o `antialias` só liga com DPR < 2;
    - não aumente esses limites. Fill-rate é o gargalo em GPU integrada e celular.
11. **Luz e sombra:**
    - sem sombras em tempo real (`shadowMap` desligado);
    - a iluminação é hemisférica + direcional, com "brilho" via `emissive` ou sprite aditivo;
    - transparência é cara, então use `depthWrite: false` e poucos objetos aditivos grandes na tela.
12. **Texturas:**
    - texturas de canvas são geradas uma vez no load;
    - mantenha potência de 2 e ≤ 1024 px;
    - `needsUpdate` só quando o conteúdo realmente muda (como o nome do jogador).
13. **Aba em segundo plano:**
    - offline, a corrida pausa com `visibilitychange`;
    - online, o jogo **não pode** pausar, porque o relógio é o do servidor.

### Carregamento

14. **Carga atual:** `three.min.js` tem cerca de 750 KB e é o maior peso. Em produção, sirva com gzip/brotli via proxy reverso (nginx/Caddy/CDN) ou adicione compressão no `server.js`.
15. **Cache:** `cache-control: no-cache` é intencional (o ETag fica para o proxy). Se adotar cache longo, versione os nomes dos arquivos.

## Testes

- **Automáticos:** `npm run ci`, que roda em segundos.
- **No navegador** (o Claude Code tem o MCP `chrome-devtools` configurado):
  1. Rode `npm start` (ou `ONLINE_ENABLED=true npm start` para testar o online) e abra `http://localhost:8000`.
  2. `window.__game.sim(30)` avança 30 s de simulação. `window.__game.loadTrack(i)` troca de pista. `window.__game.debugCam = true` mostra a câmera de cima.
  3. **Online:** abra duas abas. Na primeira, crie a sala; na segunda, use `?sala=CODIGO`. Para testar latência, rode `ONLINE_ENABLED=true SIM_LAG_MS=120 npm start`; para Wi-Fi com rajadas, some `SIM_JITTER_MS=40 SIM_STALL_MS=200`. Ligue o overlay com F3 nas duas abas.
  4. **Performance:** grave um trace de cerca de 10 s em corrida. Procure *long tasks* acima de 16 ms, GC frequente e `renderer.info.render.calls`.
- **Headless:** com Chrome headless o WebGL cai em SwiftShader (por volta de 8 fps). Números de fps e de erro de netcode medidos assim **não valem**; use um browser com GPU para medir.

## Commits e PRs

- Mensagens no imperativo, em pt-BR, no estilo `pista: adiciona chicane na Geleira`, `net: corrige migração de bots`.
- **Não** adicione `Co-Authored-By` de IA nem "Generated with…" em commits ou PRs. A autoria é só do desenvolvedor.
- PR que mexe em pista: cole a saída do `npm run validate:tracks`. PR que mexe em netcode: descreva como testou com `SIM_LAG_MS`/`SIM_JITTER_MS`/`SIM_STALL_MS` e o que o overlay F3 mostrou.
