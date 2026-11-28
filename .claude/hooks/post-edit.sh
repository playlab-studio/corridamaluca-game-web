#!/usr/bin/env bash
# PostToolUse (Edit|Write): checagem rápida do arquivo que o Claude acabou de mexer.
#  - *.js / *.mjs           -> node --check (erro de sintaxe quebra o jogo inteiro: não há build)
#  - track.js / tracks.js   -> npm run validate:tracks (fechamento, raio, auto-colisão)
# Exit 2 = devolve o stderr para o Claude corrigir na hora.
set -uo pipefail
f=$(jq -r '.tool_input.file_path // .tool_response.filePath // empty')
[[ -z "$f" || ! -f "$f" ]] && exit 0
root="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
case "$f" in
  "$root"/node_modules/*) exit 0 ;;
  *.js|*.mjs)
    out=$(node --check "$f" 2>&1) || { echo "node --check falhou em ${f#$root/}:" >&2; echo "$out" >&2; exit 2; }
    case "$(basename "$f")" in
      track.js|tracks.js)
        out=$(cd "$root" && node tools/validate-tracks.mjs 2>&1) || { echo "validate-tracks falhou:" >&2; echo "$out" >&2; exit 2; }
        ;;
    esac
    ;;
esac
exit 0
