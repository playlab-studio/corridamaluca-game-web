# CLAUDE.md — Corrida Maluca

@AGENTS.md

## Específico do Claude Code

O `AGENTS.md` acima é a fonte das regras do projeto. Aqui ficam só as peças do Claude Code configuradas no repositório.

### Automação já ligada (`.claude/settings.json`)

- **Hook PostToolUse (Edit|Write):** roda `.claude/hooks/post-edit.sh`.
  - Em qualquer `.js`/`.mjs`, faz `node --check`.
  - Em `track.js`/`tracks.js`, faz também `npm run validate:tracks`.
  - Se falhar, o erro volta para você (exit 2): **corrija antes de seguir**, não contorne.
- **Permissões:**
  - liberado sem perguntar: `npm test`, `npm run check|ci|validate:tracks`, `node --check` e o MCP do Chrome;
  - pergunta antes: `npm install`, `docker run` e edições em `three.min.js`/`package-lock.json`;
  - bloqueado: leitura de `.env`/chaves e `rm -rf`.
- **Atribuição desligada:** commits e PRs saem sem linha de coautoria de IA.

### MCP (`.mcp.json`)

- **`chrome-devtools`**, fixado em `chrome-devtools-mcp@1.14.0`.
  - Roda com perfil `--isolated`, sem CrUX e sem telemetria.
  - Serve para abrir o jogo, executar `window.__game…`, ler o console, tirar screenshot e **gravar traces de performance**.
  - É o jeito certo de verificar mudanças visuais e de fps.

### Subagentes (`.claude/agents/`)

| Agente | Quando usar |
|---|---|
| `track-designer` | Criar ou alterar pista em `tracks.js`; itera até o validador passar. |
| `perf-auditor` | Revisar um diff ou arquivo procurando alocação no loop quente, vazamento no dispose, draw calls, recompilação de shader. Só leitura. |
| `netcode-reviewer` | Qualquer mudança em `net.js`, `server.js` ou nas funções de rede do `game.js`. Revisa autoridade, anti-spoof, formato do snapshot e testes. Só leitura. |
| `playtester` | Testar no navegador via chrome-devtools: corrida offline, troca de pista, duas abas online e fps. |

### Skills (`.claude/skills/`)

- `/nova-pista <tema>`: fluxo completo para criar uma pista nova (traçado, tema, pads/caixas, validação, teste visual).
- `/playtest [pista]`: sobe o servidor, abre o jogo, simula e reporta erros de console e screenshots.
- `/perf-check`: grava trace e coleta `renderer.info`, apontando os gargalos contra as metas do AGENTS.md.

### Plugins habilitados (marketplace `claude-plugins-official`)

| Plugin | Para quê |
|---|---|
| `context7` | Docs atualizadas de Three.js e `ws` (a API do Three muda entre releases, e o projeto está na r187). |
| `modern-web-guidance` | Boas práticas web atuais (performance, APIs de browser). |
| `security-guidance` | Avisos de segurança nas edições e revisão de diff. |
| `code-simplifier` | Agente de limpeza do código recém-mexido; o `game.js` é grande. |
| `claude-md-management` | Manter este arquivo e o AGENTS.md atualizados com o que for aprendido. |

Opcional, por máquina: `typescript-lsp`, para navegação e diagnósticos em JS. Exige `npm i -g typescript typescript-language-server`.

### Como trabalhar aqui

- **Leia a seção certa antes de editar o `game.js`.** São cerca de 2000 linhas: use Grep pelos títulos `// ====` ou pelo nome da função, sem ler o arquivo inteiro.
- **Mudança de gameplay ou visual:** depois do `npm run ci`, peça ao `playtester` (ou rode `/playtest`) para ver de fato no navegador.
- **Mudança no hot loop ou na cena:** passe pelo `perf-auditor` antes de concluir.
- **Mudança de protocolo:** adicione o teste em `tests/protocol.test.mjs` e passe pelo `netcode-reviewer`.
