---
name: nova-pista
description: Cria uma pista nova no Corrida Maluca (traçado, tema, pads e caixas) e valida até passar. Use quando pedirem um mapa ou pista nova, ou uma variação de uma existente.
argument-hint: "<tema ou ideia da pista>"
---

# Nova pista: $ARGUMENTS

1. Leia a seção *Pistas* do `AGENTS.md` e o topo de `tracks.js`. Liste os `id` existentes para não repetir.
2. Delegue ao subagente **track-designer** com este briefing:
   - a ideia: "$ARGUMENTS";
   - pelo menos 2 manobras que nenhuma pista atual combina do mesmo jeito;
   - uma volta de 4–5,5 km;
   - um tema com paleta própria (céu, fog, luz, oceano, trilhos) e um `centerpiece` existente.
3. Quando ele terminar, rode você mesmo:
   ```bash
   npm run validate:tracks && npm test
   ```
4. Teste visual. Com o MCP chrome-devtools disponível, use o subagente **playtester** em modo "só a pista nova": screenshot de cima (`debugCam`), screenshot em corrida e 20 s de `sim` sem erros de console.
5. Responda com:
   - o nome e o ícone;
   - a saída do validador;
   - a sequência de manobras;
   - os screenshots;
   - qualquer ajuste em `game.js` (por exemplo, decoração nova por `tag`).
