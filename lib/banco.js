// Banco: Firebase Realtime Database (FIREBASE_DB_URL + FIREBASE_SERVICE_ACCOUNT ou FIREBASE_DB_SECRET),
// ou Upstash Redis (instalado pela integração do Vercel). O Firebase tem preferência.
// Sem as variáveis, usa uma cópia em memória com os mesmos comandos (para testes locais).
//
// Todas as contagens usam conjuntos (SADD/SUNIONSTORE) e não HyperLogLog: o número de
// jogadores é exato, sem a margem de erro de ~1% do PFCOUNT.
import { Redis } from '@upstash/redis';
import { firebase, lerContaServico } from './firebase.js';

const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

/** Implementação em memória dos comandos usados (mesma assinatura do @upstash/redis). */
export function memoria() {
  const kv = new Map();
  const tipo = (k, criar) => {
    if (!kv.has(k) && criar) kv.set(k, criar());
    return kv.get(k);
  };
  const conj = (k) => tipo(k, () => new Set());
  const zs = (k) => tipo(k, () => new Map());
  const hash = (k) => tipo(k, () => ({}));
  const membrosDe = (k) => (kv.get(k) instanceof Set ? kv.get(k) : new Set());
  const api = {
    async get(k) { const v = kv.get(k); return typeof v === 'string' ? v : null; },
    async set(k, v, o = {}) {
      const ant = typeof kv.get(k) === 'string' ? kv.get(k) : null;
      if (o.nx && kv.has(k)) return o.get ? ant : null;
      kv.set(k, String(v));
      return o.get ? ant : 'OK';
    },
    async del(...ks) { let n = 0; for (const k of ks) if (kv.delete(k)) n++; return n; },
    async expire() { return 1; },
    async sadd(k, ...v) { const s = conj(k); let n = 0; for (const x of v) if (!s.has(String(x))) { s.add(String(x)); n++; } return n; },
    async scard(k) { return membrosDe(k).size; },
    async smembers(k) { return [...membrosDe(k)]; },
    async sunionstore(dest, ...ks) { const u = new Set(); for (const k of ks) for (const x of membrosDe(k)) u.add(x); kv.set(dest, u); return u.size; },
    async sinterstore(dest, ...ks) {
      const [a, ...resto] = ks.map(membrosDe);
      const r = new Set([...(a || [])].filter((x) => resto.every((s) => s.has(x))));
      kv.set(dest, r); return r.size;
    },
    async sdiffstore(dest, ...ks) {
      const [a, ...resto] = ks.map(membrosDe);
      const r = new Set([...(a || [])].filter((x) => !resto.some((s) => s.has(x))));
      kv.set(dest, r); return r.size;
    },
    async zadd(k, a, ...b) {
      const opcoes = a && 'member' in a ? {} : a;
      const itens = a && 'member' in a ? [a, ...b] : b;
      const z = zs(k); let n = 0;
      for (const { score, member } of itens) {
        const m = String(member), atual = z.get(m);
        if (opcoes.nx && atual !== undefined) continue;
        if (opcoes.gt && atual !== undefined && !(score > atual)) continue;
        if (atual === undefined) n++;
        z.set(m, Number(score));
      }
      return n;
    },
    async zcard(k) { return kv.get(k) instanceof Map ? kv.get(k).size : 0; },
    async zrange(k, _a, _b, o = {}) {
      const z = kv.get(k) instanceof Map ? [...kv.get(k)].sort((x, y) => x[1] - y[1]) : [];
      return o.withScores ? z.flatMap(([m, s]) => [m, s]) : z.map(([m]) => m);
    },
    async hincrby(k, f, n) { const h = hash(k); h[f] = (h[f] || 0) + n; return h[f]; },
    async hgetall(k) { const h = kv.get(k); return h && !(h instanceof Set) && !(h instanceof Map) && typeof h === 'object' && !Array.isArray(h) ? { ...h } : null; },
    async lpush(k, ...v) { const l = tipo(k, () => []); l.unshift(...v.reverse()); return l.length; },
    async ltrim(k, a, b) { const l = kv.get(k) || []; kv.set(k, l.slice(a, b + 1)); return 'OK'; },
    async lrange(k, a, b) { const l = kv.get(k) || []; return l.slice(a, b === -1 ? undefined : b + 1); },
    pipeline() {
      const fila = [];
      const p = new Proxy({}, {
        get: (_, nome) => nome === 'exec'
          ? async () => { const r = []; for (const f of fila) r.push(await f()); return r; }
          : (...a) => { fila.push(() => api[nome](...a)); return p; },
      });
      return p;
    },
  };
  return api;
}

const fbUrl = (process.env.FIREBASE_DB_URL || '').trim();
const fbConta = process.env.FIREBASE_SERVICE_ACCOUNT;
const fbSegredo = (process.env.FIREBASE_DB_SECRET || '').trim();
const usaFirebase = !!(fbUrl && (fbConta || fbSegredo));

export const banco = usaFirebase
  ? firebase({ url: fbUrl, conta: fbConta ? lerContaServico(fbConta) : null, segredo: fbSegredo || undefined })
  : url && token ? new Redis({ url, token }) : (globalThis.__bancoMemoria ||= memoria());
// Mantém o histórico existente no namespace original.
function redisComPrefixo(redis, prefixo) {
  const prefixar = (chave) => `${prefixo}:${chave}`;
  const variasChaves = new Set(['del', 'sunionstore', 'sinterstore', 'sdiffstore']);
  const adaptar = (alvo) => new Proxy({}, {
    get: (_, cmd) => {
      if (cmd === 'pipeline') return () => adaptar(alvo.pipeline());
      if (cmd === 'exec') return () => alvo.exec();
      return (chave, ...args) => alvo[cmd](prefixar(chave), ...(variasChaves.has(cmd) ? args.map(prefixar) : args));
    }
  });
  return adaptar(redis);
}

export const bancoFiveDawns = usaFirebase
  ? firebase({ url: fbUrl, conta: fbConta ? lerContaServico(fbConta) : null, segredo: fbSegredo || undefined, namespace: 'five-dawns' })
  : url && token ? redisComPrefixo(banco, 'five-dawns') : (globalThis.__bancoFiveDawnsMemoria ||= memoria());
// Acessos do teste do Rio Dead Delivery: espaço próprio, sem misturar com os números dos jogos.
export const bancoRio = usaFirebase
  ? firebase({ url: fbUrl, conta: fbConta ? lerContaServico(fbConta) : null, segredo: fbSegredo || undefined, namespace: 'rio-teste' })
  : url && token ? redisComPrefixo(banco, 'rio-teste') : (globalThis.__bancoRioMemoria ||= memoria());
export const configurado = usaFirebase || !!(url && token);
export const nomeBanco = usaFirebase ? 'firebase' : url && token ? 'upstash' : 'memoria';
