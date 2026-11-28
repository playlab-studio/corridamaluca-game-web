---
name: perf-check
description: Mede a performance do Corrida Maluca no Chrome (trace de 10 s em corrida, draw calls, memória de GPU na troca de pista) e compara com as metas do AGENTS.md. Use quando o fps cair ou antes de juntar mudanças pesadas de render.
---

# Perf check

As metas estão no `AGENTS.md`: 60 fps em GPU integrada, ≤ 150 draw calls e zero crescimento de memória na troca de pista.

1. **Estática.** Chame o subagente **perf-auditor** sobre as mudanças pendentes (ou sobre o `game.js` inteiro, se não houver diff).
2. **Dinâmica**, com o MCP `chrome-devtools`:
   1. Rode `npm start` em background, se não estiver no ar, e abra `http://localhost:8000`.
   2. Inicie uma corrida solo e espere a contagem (cerca de 4,5 s).
   3. Por pista, avalie
      `({calls: __game.renderer.info.render.calls, tris: __game.renderer.info.render.triangles, ...__game.renderer.info.memory})`
      e anote.
   4. Rode `__game.loadTrack(i)` em todas as pistas, 2 vezes seguidas, e compare `renderer.info.memory` no início e no fim. Crescimento indica vazamento no `disposeWorld()`.
   5. Grave um trace de performance de cerca de 10 s em corrida. Extraia as *long tasks* acima de 16 ms, a fração scripting/rendering/GC e os eventos de Major GC.
3. **Ressalva.** Se o Chrome estiver rodando com SwiftShader (headless ou sem GPU), diga que fps e tempos de frame não são representativos e reporte só draw calls, memória e GC.
4. **Relatório.** Uma tabela por pista (calls, triângulos, geometrias, texturas), os achados do perf-auditor e uma lista curta de ações priorizadas.
