// Cliente de rede: WebSocket + sincronização de relógio com o servidor.
// net.now() devolve o "horário do servidor" em ms, usado para largada simultânea,
// tempos de volta iguais em todas as telas e para calcular a idade de cada pacote.
export class Net {
  constructor() {
    this.ws = null;
    this.handlers = {};
    this.offset = 0;     // offset em uso (muda devagar)
    this.target = 0;     // offset medido (amostra de menor RTT)
    this.slewT = 0;
    this.rtt = 0;
    this.samples = [];
    this.id = -1;
    this.pingTimer = 0;
  }

  static defaultUrl() {
    const q = new URLSearchParams(location.search).get('server');
    if (q) return q;
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }

  // /config.json do mesmo servidor do WebSocket (vale também com ?server=wss://outro-host/ws)
  static configUrl() {
    const u = new URL(Net.defaultUrl(), location.href);
    u.protocol = u.protocol === 'wss:' ? 'https:' : u.protocol === 'ws:' ? 'http:' : u.protocol;
    u.pathname = u.pathname.replace(/\/ws\/?$/, '') + '/config.json';
    u.search = ''; u.hash = '';
    return u.href;
  }

  // o servidor libera o online? (ONLINE_ENABLED=true). Qualquer falha = só solo.
  static async onlineEnabled() {
    try {
      const r = await fetch(Net.configUrl(), { cache: 'no-store', signal: AbortSignal.timeout?.(4000) });
      return r.ok && (await r.json())?.online === true;
    } catch { return false; }
  }

  on(type, fn) { this.handlers[type] = fn; return this; }

  connect(url = Net.defaultUrl()) {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(url); } catch (e) { reject(e); return; }
      this.ws = ws;
      let opened = false;
      const to = setTimeout(() => { if (!opened) { ws.close(); reject(new Error('timeout')); } }, 6000);
      ws.onopen = () => {
        opened = true; clearTimeout(to);
        for (let i = 0; i < 5; i++) setTimeout(() => this.ping(), i * 120);
        this.pingTimer = setInterval(() => this.ping(), 2000);
        resolve();
      };
      ws.onerror = () => { if (!opened) { clearTimeout(to); reject(new Error('connect')); } };
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        const wasOpen = opened;
        this.ws = null;
        if (wasOpen) this.handlers.close?.();
      };
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.t === 'pong') { this.onPong(m); return; }
        this.handlers[m.t]?.(m);
      };
    });
  }

  get open() { return !!this.ws && this.ws.readyState === 1; }
  send(obj) { if (this.open) this.ws.send(JSON.stringify(obj)); }
  close() { const ws = this.ws; this.ws = null; clearInterval(this.pingTimer); if (ws) { ws.onclose = null; ws.close(); } }

  ping() { this.send({ t: 'ping', c: performance.now() }); }
  onPong(m) {
    const now = performance.now();
    const rtt = now - m.c;
    // guarda as últimas amostras e usa a de menor RTT (a mais confiável) pro offset
    this.samples.push({ rtt, off: m.s + rtt / 2 - now });
    if (this.samples.length > 12) this.samples.shift();
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.target = best.off;
    // nas primeiras amostras (ou com erro grande) ajusta de uma vez; depois só desliza (offsetAt)
    if (this.samples.length < 5 || Math.abs(this.target - this.offset) > 250) this.offset = this.target;
    this.rtt = this.rtt ? this.rtt * 0.7 + rtt * 0.3 : rtt;
  }
  // Desliza o offset até o medido a no máx. 5% do tempo decorrido (50 µs por ms). Pular direto fazia
  // todos os karts remotos darem um tranco quando a melhor amostra de ping mudava.
  offsetAt(t) {
    const dt = Math.max(0, t - this.slewT), d = this.target - this.offset, max = dt * 0.05;
    this.slewT = Math.max(this.slewT, t);
    this.offset += d > max ? max : d < -max ? -max : d;
    return this.offset;
  }
  now() { const t = performance.now(); return t + this.offsetAt(t); }
}
