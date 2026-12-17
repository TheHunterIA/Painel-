// Banco: Firebase Realtime Database (plano gratuito Spark), pela API REST.
//
// Por que o Realtime Database: o plano gratuito não conta operações (o Upstash gratuito para em
// 500 mil comandos/mês). Os limites dele são 1 GB guardado e 10 GB/mês baixados.
//
// Este módulo imita os comandos de gravação que eventos.js usa (set NX GET, sadd, zadd, hincrby,
// lpush), e cada pipeline vira UMA requisição (PATCH com vários caminhos). Para o resumo, o painel
// baixa os dias do período de uma vez e calcula tudo numa cópia em memória (memoria() de banco.js),
// com o mesmo código de resumo.js.
//
// Onde fica cada chave (k = chave do Redis com . # $ [ ] / % trocados por %XX):
//   d/<dia>/<tipo>/<k>   chaves que têm o dia no nome (<seg>:<nome>:<dia>[:...])
//   g/<tipo>/<k>         as outras (pd:, pf:, segs, msegs, marco)
//   e/<dia>/<k>/<id>     listas (últimos erros), separadas pelo dia em que chegaram
// tipos: v = texto · s = conjunto (membro: true) · h = hash (campo: número)
//        zn = zset "o 1º vale" (membro/nota: true, lê a menor) · zg = zset "só aumenta" (lê a maior)
// Guardar cada nota como filho (em vez de ler e comparar) deixa toda gravação sem leitura e sem
// corrida: duas batidas de tempo fora de ordem não podem baixar o tempo de uma play.
import { createSign } from 'node:crypto';
import { memoria } from './banco.js';
import { MARCO_INI, ULTIMO_EVENTO_FIVE_DAWNS } from './eventos.js';

const DIA = /:(\d{4}-\d{2}-\d{2})(?::|$)/;
const enc = (s) => String(s).replace(/[.#$[\]/%\x00-\x1f\x7f]/g, (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const dec = (s) => String(s).replace(/%([0-9a-f]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));

export function caminho(chave, tipo) {
  const m = DIA.exec(chave);
  return m ? `d/${m[1]}/${tipo}/${enc(chave)}` : `g/${tipo}/${enc(chave)}`;
}

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

/** Lê a conta de serviço da variável (JSON colado, ou o JSON em base64). */
export function lerContaServico(txt) {
  if (!txt) return null;
  let s = String(txt).trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
  if (!s.startsWith('{')) s = Buffer.from(s, 'base64').toString('utf8');
  const sa = JSON.parse(s);
  if (sa.private_key) sa.private_key = sa.private_key.replace(/\\n/g, '\n');
  return sa;
}

/**
 * @param {object} o
 * @param {string} o.url        https://<projeto>-default-rtdb.<região>.firebasedatabase.app (ou .firebaseio.com)
 * @param {object} [o.conta]    conta de serviço (JSON do Firebase) — gera o token OAuth
 * @param {string} [o.segredo]  "segredo do banco" antigo do Firebase (alternativa à conta de serviço)
 * @param {string} [o.token]    token fixo (só testes com o emulador: "owner")
 */
export function firebase(o) {
  const base = new URL(String(o.url).trim());
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  let tok = null, tokFim = 0;
  const cacheDias = new Map();

  async function auth() {
    if (o.token) return ['access_token', o.token];
    if (o.segredo) return ['auth', o.segredo];
    if (!o.conta) throw new Error('Firebase sem credencial');
    const agora = Math.floor(Date.now() / 1000);
    if (!tok || agora > tokFim - 120) {
      const cab = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
      const corpo = b64url(JSON.stringify({
        iss: o.conta.client_email,
        scope: 'https://www.googleapis.com/auth/firebase.database https://www.googleapis.com/auth/userinfo.email',
        aud: 'https://oauth2.googleapis.com/token', iat: agora, exp: agora + 3600,
      }));
      const ass = b64url(createSign('RSA-SHA256').update(cab + '.' + corpo).sign(o.conta.private_key));
      const r = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${cab}.${corpo}.${ass}` }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.access_token) throw new Error('Token do Google recusado: ' + (j.error_description || j.error || r.status));
      tok = j.access_token;
      tokFim = agora + (Number(j.expires_in) || 3600);
    }
    return ['access_token', tok];
  }

  async function req(metodo, cam, corpo, cab = {}, extra = {}) {
    const caminho = [o.namespace, ...cam.split('/')].filter(Boolean).join('/');
    const u = new URL(caminho + '.json', base);
    for (const [k, v] of base.searchParams) u.searchParams.set(k, v);
    const [ak, av] = await auth();
    u.searchParams.set(ak, av);
    for (const [k, v] of Object.entries(extra)) u.searchParams.set(k, v);
    const r = await fetch(u, { method: metodo, headers: { 'content-type': 'application/json', ...cab }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    const txt = await r.text();
    let v = null;
    try { v = txt ? JSON.parse(txt) : null; } catch { v = txt; }
    if (!r.ok && r.status !== 412) throw new Error(`Firebase ${metodo} ${r.status}: ${typeof v === 'object' && v ? v.error || JSON.stringify(v) : v}`);
    return { status: r.status, v, etag: r.headers.get('etag') };
  }

  /** Grava vários caminhos de uma vez (uma requisição). */
  const patch = (mudancas) => (Object.keys(mudancas).length ? req('PATCH', '/', mudancas) : null);

  /** Mudanças de um comando de gravação (sem leitura). Devolve null se o comando precisa de leitura. */
  function mudancas(nome, a, m) {
    if (nome === 'sadd') { const [k, ...vs] = a; for (const x of vs) m[`${caminho(k, 's')}/${enc(x)}`] = true; return 1; }
    if (nome === 'zadd') {
      const [k, x, ...resto] = a;
      const opc = x && 'member' in x ? {} : x;
      const itens = x && 'member' in x ? [x, ...resto] : resto;
      if (k === ULTIMO_EVENTO_FIVE_DAWNS) {
        // Um único horário por segmento. O servidor carimba a gravação sem acumular heartbeats.
        for (const { member } of itens) m[`g/${ULTIMO_EVENTO_FIVE_DAWNS}/${enc(member)}`] = { '.sv': 'timestamp' };
        return itens.length;
      }
      const t = opc.nx ? 'zn' : 'zg';
      for (const { score, member } of itens) m[`${caminho(k, t)}/${enc(member)}/${enc(Math.round(Number(score)))}`] = true;
      return itens.length;
    }
    if (nome === 'hincrby') { const [k, f, n] = a; m[`${caminho(k, 'h')}/${enc(f)}`] = { '.sv': { increment: Number(n) } }; return n; }
    if (nome === 'lpush') {
      const [k, ...vs] = a;
      vs.forEach((x, i) => {
        // dia em que chegou: o "t" do próprio item (erros), senão agora
        let t = Date.now();
        try { const j = JSON.parse(x); if (Number.isFinite(j?.t)) t = j.t; } catch { /* texto simples */ }
        const dia = new Date(t).toISOString().slice(0, 10); m[`e/${dia}/${enc(k)}/${String(t).padStart(15, '0')}${i}${Math.random().toString(36).slice(2, 7)}`] = String(x);
      });
      return vs.length;
    }
    if (nome === 'ltrim' || nome === 'expire') return 'OK'; // listas: o resumo só lê os dias do período
    return null;
  }

  const api = {
    async get(k) { const { v } = await req('GET', caminho(k, 'v')); return v == null ? null : String(v); },
    /** SET com nx/get como no Redis. NX é atômico (ETag): duas requisições, sem corrida. */
    async set(k, valor, opc = {}) {
      const cam = caminho(k, 'v');
      if (!opc.nx) {
        const ant = opc.get ? (await req('GET', cam)).v : null;
        await req('PUT', cam, String(valor));
        return opc.get ? (ant == null ? null : String(ant)) : 'OK';
      }
      const atual = await req('GET', cam, undefined, { 'X-Firebase-ETag': 'true' });
      if (atual.v != null) return opc.get ? String(atual.v) : null;
      const r = await req('PUT', cam, String(valor), { 'if-match': atual.etag || 'null_etag' });
      if (r.status === 412) return opc.get ? (r.v == null ? null : String(r.v)) : null; // outro chegou antes
      return opc.get ? null : 'OK';
    },
    async del(...ks) { const m = {}; for (const k of ks) for (const t of ['v', 's', 'h', 'zn', 'zg']) m[caminho(k, t)] = null; await patch(m); return ks.length; },
    // comandos de gravação fora de um pipeline: uma requisição cada
    ...Object.fromEntries(['sadd', 'zadd', 'hincrby', 'lpush', 'ltrim', 'expire'].map((n) => [n, async (...a) => {
      const m = {};
      const x = mudancas(n, a, m);
      await patch(m);
      return x;
    }])),
    pipeline() {
      const fila = [];
      const p = new Proxy({}, {
        get: (_, nome) => nome === 'exec'
          ? async () => {
            const m = {}, r = [];
            for (const [n, a] of fila) {
              const x = mudancas(n, a, m);
              r.push(x === null ? await api[n](...a) : x);
            }
            await patch(m);
            return r;
          }
          : (...a) => { fila.push([nome, a]); return p; },
      });
      return p;
    },

    /**
     * Baixa os dias pedidos (e as chaves globais do resumo) para uma cópia em memória.
     * Dias já fechados ficam guardados enquanto a função continua quente.
     */
    async instantaneo(dias, hoje, incluirAtividade = false) {
      const mem = memoria();
      const atividade = incluirAtividade ? req('GET', `g/${ULTIMO_EVENTO_FIVE_DAWNS}`) : null;
      const [segs, msegs, marco, ultimos] = await Promise.all([req('GET', caminho('segs', 's')), req('GET', caminho('msegs', 's')), req('GET', caminho(MARCO_INI, 'v')), atividade]);
      for (const [seg, score] of Object.entries(ultimos?.v || {})) {
        if (Number.isFinite(score)) await mem.zadd(ULTIMO_EVENTO_FIVE_DAWNS, { member: dec(seg), score });
      }
      for (const [k, r] of [['segs', segs], ['msegs', msegs]]) {
        if (r.v && typeof r.v === 'object') await mem.sadd(k, ...Object.keys(r.v).map(dec));
      }
      if (marco.v != null) await mem.set(MARCO_INI, String(marco.v));

      const baixar = async (dia) => {
        const c = cacheDias.get(dia);
        if (c && dia < hoje && Date.now() - c.t < CACHE_DIA_MS) return c.v;
        const [d, e] = await Promise.all([req('GET', `d/${dia}`), req('GET', `e/${dia}`)]);
        const v = { d: d.v || {}, e: e.v || {} };
        if (dia < hoje) { if (cacheDias.size > 200) cacheDias.clear(); cacheDias.set(dia, { t: Date.now(), v }); }
        return v;
      };
      // no máximo 8 de cada vez (o plano gratuito aceita 100 conexões simultâneas)
      const res = new Array(dias.length);
      let prox = 0;
      await Promise.all(Array.from({ length: Math.min(8, dias.length) }, async () => {
        while (prox < dias.length) { const i = prox++; res[i] = await baixar(dias[i]); }
      }));
      const listas = new Map();
      for (const { d, e } of res) {
        for (const [tipo, chaves] of Object.entries(d)) {
          for (const [ck, val] of Object.entries(chaves || {})) {
            const k = dec(ck);
            if (tipo === 's') await mem.sadd(k, ...Object.keys(val).map(dec));
            else if (tipo === 'h') for (const [f, n] of Object.entries(val)) await mem.hincrby(k, dec(f), Number(n) || 0);
            else if (tipo === 'v') await mem.set(k, String(val));
            else if (tipo === 'zn' || tipo === 'zg') {
              for (const [membro, notas] of Object.entries(val)) {
                const ns = Object.keys(notas).map((x) => Number(dec(x))).filter(Number.isFinite);
                if (ns.length) await mem.zadd(k, { score: tipo === 'zn' ? Math.min(...ns) : Math.max(...ns), member: dec(membro) });
              }
            }
          }
        }
        for (const [ck, itens] of Object.entries(e)) {
          const k = dec(ck);
          if (!listas.has(k)) listas.set(k, []);
          listas.get(k).push(...Object.entries(itens || {}));
        }
      }
      // lista: mais nova primeiro, no máximo 200 (como o LPUSH + LTRIM do Redis)
      for (const [k, itens] of listas) {
        const ord = itens.sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(-200).map((x) => x[1]);
        if (ord.length) await mem.lpush(k, ...ord);
      }
      return mem;
    },
  };
  return api;
}

const CACHE_DIA_MS = 60 * 60 * 1000;
