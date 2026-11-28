---
name: playtest
description: Sobe o servidor do Corrida Maluca, abre o jogo no Chrome via MCP e faz um teste de fumaça (offline, pistas, online opcional). Use para confirmar que uma mudança funciona no jogo real.
argument-hint: "[id-da-pista | online | tudo]"
---

# Playtest ($ARGUMENTS)

1. Rode `npm run ci` primeiro. Se falhar, pare e conserte; não adianta abrir o browser.
2. Delegue ao subagente **playtester** com o escopo:
   - vazio ou o id de uma pista: roteiro offline nessa pista (ou em `nuvens`);
   - `online`: roteiro online com duas abas, com o servidor iniciado com `ONLINE_ENABLED=true SIM_LAG_MS=120`;
   - `tudo`: o roteiro completo, todas as pistas e o online.
3. Repasse o relatório: ✅/❌ por item, erros de console, screenshots e passos para reproduzir.
4. Se você iniciou o servidor só para o teste, encerre-o no fim.
