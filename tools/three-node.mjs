// Permite que track.js/tracks.js (que fazem `import 'three'` via importmap no browser)
// rodem no Node sem instalar o pacote `three`: resolve 'three' -> ./three.min.js (mesma r187 do jogo).
import { register } from 'node:module';

const THREE_URL = new URL('../three.min.js', import.meta.url).href;
const hooks = `
export async function resolve(spec, ctx, next) {
  if (spec === 'three') return { url: ${JSON.stringify(THREE_URL)}, format: 'module', shortCircuit: true };
  return next(spec, ctx);
}
export async function load(url, ctx, next) {
  if (url === ${JSON.stringify(THREE_URL)}) return { ...(await next(url, { ...ctx, format: 'module' })), format: 'module' };
  return next(url, ctx);
}`;
register('data:text/javascript,' + encodeURIComponent(hooks));
