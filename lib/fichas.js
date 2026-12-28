// A ficha de cada testador do Rio Dead Delivery: uma sessão por vez que ele abriu o jogo.
//
//   sessoes:<codigo>      a lista (JSON) dos números das sessões
//   aparelho:<codigo>     o último dispositivo que ele usou
//   sessao:<codigo>:<id>  a sessão inteira (JSON), como o jogo mandou. Cada envio substitui o anterior.
//
// Só entram campos conhecidos, com tamanho limitado. O que chega é texto de fora: a página nunca o usa como HTML.
import { conferir } from './acessos.js';

const MAX_SESSOES = 300, MAX_EVENTOS = 400;
const json = (v, vazio) => { if (!v) return vazio; return typeof v === 'string' ? JSON.parse(v) : v; };
const n = (v) => (Number.isFinite(Number(v)) ? Math.max(-1e15, Math.min(1e15, Number(v))) : 0);
const t = (v, m = 90) => String(v ?? '').slice(0, m);
const pos = (p) => p && typeof p === 'object' ? { d: n(p.d), h: n(p.h), tela: t(p.tela, 12), pe: n(p.pe), bairro: t(p.bairro, 40), x: n(p.x), z: n(p.z), vida: n(p.vida), faz: t(p.faz), hoje: n(p.hoje) } : null;
const valor = (x, k) => {
  if (Array.isArray(x)) return x.slice(0, 12).map((v) => (typeof v === 'number' ? n(v) : v && typeof v === 'object' ? pos(v) : t(v, k === 'relato' ? 1500 : 300)));
  return typeof x === 'number' ? n(x) : t(x, 300);
};

// os números da partida. motos: segundos em cada uma, pelo nome
const numeros = (q) => {
  if (!q || typeof q !== 'object') return null;
  const r = { motos: Object.fromEntries(Object.entries(q.motos && typeof q.motos === 'object' ? q.motos : {}).filter(([k]) => /^[\p{L}\d ()-]{1,30}$/u.test(k)).slice(0, 20).map(([k, v]) => [k, n(v)])) };
  for (const k of ['pri', 'ch', 'chOk', 'so', 'soOk', 'pil', 'pe']) r[k] = n(q[k]);
  return r;
};

export function limparSessao(s) {
  if (!s || typeof s !== 'object' || !/^[a-f0-9]{16}$/.test(s.id)) return null;
  const a = s.ap || {}, f = s.fps || {};
  return {
    id: s.id, ini: n(s.ini), fim: n(s.fim), seg: n(s.seg), carga: n(s.carga),
    ap: { tipo: t(a.tipo, 20), so: t(a.so, 20), modelo: t(a.modelo, 40), nav: t(a.nav, 20), tela: t(a.tela, 20), gpu: t(a.gpu) },
    ctl: t(s.ctl, 12), q: t(s.q, 20), fps: { m: n(f.m), p: n(f.p), t: n(f.t) }, pos: pos(s.pos), n: numeros(s.n),
    ev: (Array.isArray(s.ev) ? s.ev : []).slice(-MAX_EVENTOS).filter((e) => e && typeof e === 'object').map((e) => {
      const r = { s: n(e.s), k: t(e.k, 12) };
      if (e.d !== undefined) { r.d = n(e.d); r.h = n(e.h); }
      if (e.x !== undefined) r.x = valor(e.x, r.k);
      return r;
    }),
  };
}

/** Guarda a sessão, se o navegador for mesmo o dono do código. */
export async function guardar(banco, { codigo, ficha, sessao }, agora = Date.now()) {
  const c = await conferir(banco, { codigo, ficha, novo: false, visita: false }, agora);
  if (!c.ok) return c;
  const s = limparSessao(sessao);
  if (!s) return { ok: false, motivo: 'invalido' };
  const lista = json(await banco.get('sessoes:' + c.codigo), []);
  if (!lista.includes(s.id)) {
    if (lista.length >= MAX_SESSOES) return { ok: false, motivo: 'cheio' };
    await banco.set('sessoes:' + c.codigo, JSON.stringify([...lista, s.id]));
    await banco.set('aparelho:' + c.codigo, [s.ap.tipo, s.ap.modelo, s.ap.so, s.ap.nav].filter(Boolean).join(', ')); // o último, pra lista
  } else {
    // um envio atrasado não apaga o mais novo
    const ja = json(await banco.get(`sessao:${c.codigo}:${s.id}`), null);
    if (ja && ja.fim > s.fim) return { ok: true };
  }
  await banco.set(`sessao:${c.codigo}:${s.id}`, JSON.stringify(s));
  return { ok: true };
}

/** As sessões de um código, da mais nova pra mais antiga. */
export async function lerFicha(banco, codigo) {
  const lista = json(await banco.get('sessoes:' + codigo), []);
  const L = await Promise.all(lista.map(async (id) => json(await banco.get(`sessao:${codigo}:${id}`), null)));
  return L.filter(Boolean).sort((a, b) => b.ini - a.ini);
}

export async function apagarFicha(banco, codigo) {
  const lista = json(await banco.get('sessoes:' + codigo), []);
  await banco.del('sessoes:' + codigo, 'aparelho:' + codigo, ...lista.map((id) => `sessao:${codigo}:${id}`));
}
