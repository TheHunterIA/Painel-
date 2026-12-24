// Calcula os números do painel a partir das chaves gravadas por eventos.js.
// As definições seguem o Data Dictionary da CrazyGames (ver LEIA-ME.md, "Como cada número é calculado").
import { MARCOS, PASSOS, PASSOS_FIVE_DAWNS, ACOES_FIVE_DAWNS, COM_CAUSA, ULTIMO_EVENTO_FIVE_DAWNS, MODOS_FIVE_DAWNS, APARELHOS, GRUPOS_APARELHO, aparelhoDoSeg, FAIXAS_FPS, NIVEIS, diaUTC, MARCO, MARCO_INI, economico } from './eventos.js';

const DIA = /^\d{4}-\d{2}-\d{2}$/;
const valido = (s) => typeof s === 'string' && DIA.test(s) && !Number.isNaN(Date.parse(s));
export const somaDias = (d, n) => diaUTC(Date.parse(d) + n * 864e5);
export const listaDias = (de, ate) => {
  const o = [];
  for (let d = de; d <= ate; d = somaDias(d, 1)) o.push(d);
  return o;
};
const pct = (a, b) => (b > 0 ? a / b : null);

/** Fila de comandos num pipeline, com as respostas na ordem. */
function lote(banco) {
  const p = banco.pipeline();
  const eco = economico();
  let n = 0;
  const tmps = [];
  const tag = Math.random().toString(36).slice(2, 10);
  return {
    cmd(nome, ...a) { p[nome](...a); return n++; },
    /** Tamanho da união de vários conjuntos (exato). */
    uniao(chaves) {
      const t = `tmp:${tag}:${tmps.length}`;
      tmps.push(t);
      const i = this.cmd('sunionstore', t, ...chaves);
      if (!eco) this.cmd('expire', t, 120);
      return { i, t };
    },
    inter(a, b) {
      const t = `tmp:${tag}:${tmps.length}`;
      tmps.push(t);
      const i = this.cmd('sinterstore', t, a, b);
      if (!eco) this.cmd('expire', t, 120);
      return i;
    },
    diff(a, b) {
      const t = `tmp:${tag}:${tmps.length}`;
      tmps.push(t);
      const i = this.cmd('sdiffstore', t, a, b);
      if (!eco) this.cmd('expire', t, 120);
      return { i, t };
    },
    async exec() {
      const r = n ? await p.exec() : [];
      if (tmps.length) {
        const q = banco.pipeline();
        for (let j = 0; j < tmps.length; j += 200) q.del(...tmps.slice(j, j + 200));
        await q.exec();
      }
      return r;
    },
  };
}

/** Pares [membro, nota] de um zrange withScores (o Upstash devolve a lista achatada). */
function pares(r) {
  const o = [];
  if (!Array.isArray(r)) return o;
  if (r.length && typeof r[0] === 'object' && r[0] !== null && 'member' in r[0]) return r.map((x) => [String(x.member), Number(x.score)]);
  for (let i = 0; i + 1 < r.length; i += 2) o.push([String(r[i]), Number(r[i + 1])]);
  return o;
}

const mediana = (v) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * @param {object} q { de, ate, origem: 'cg'|'fora'|'qa'|'todos', disp: 'pc'|'mob'|'cel'|'tab'|'todos' }
 * @param {number} agora Date.now()
 */
/** Período pedido, limitado a hoje e a 92 dias. */
export function intervalo(q, hoje) {
  let ate = valido(q.ate) ? q.ate : hoje;
  let de = valido(q.de) ? q.de : somaDias(ate, -6);
  if (ate > hoje) ate = hoje;
  if (de > ate) de = ate;
  if (Date.parse(ate) - Date.parse(de) > 91 * 864e5) de = somaDias(ate, -91);
  return { de, ate };
}

/**
 * Resumo em qualquer banco. O Firebase não faz contas no servidor: baixa os dias do período (e os
 * 7 seguintes, para a retenção D1/D7) para uma cópia em memória e calcula nela.
 */
export async function resumoDe(banco, q = {}, agora = Date.now()) {
  if (!banco.instantaneo) return calcularResumo(banco, q, agora);
  const hoje = diaUTC(agora);
  const { de, ate } = intervalo(q, hoje);
  const fim = somaDias(ate, 7) < hoje ? somaDias(ate, 7) : hoje;
  return calcularResumo(await banco.instantaneo(listaDias(de, fim), hoje, q.jogo === 'five-dawns'), q, agora);
}

export async function calcularResumo(banco, q = {}, agora = Date.now()) {
  const hoje = diaUTC(agora);
  let { de, ate } = intervalo(q, hoje);
  const origem = ['cg', 'fora', 'qa', 'todos'].includes(q.origem) ? q.origem : 'cg';
  const disp = q.disp in GRUPOS_APARELHO || q.disp === 'todos' ? q.disp : 'todos';

  // ?marco=1: só as plays criadas depois que o marcador entrou no ar (segmentos MARCO + seg)
  const marco = q.marco === '1' || q.marco === 1 || q.marco === true;
  let marcoIni = null;
  if (marco) {
    marcoIni = Number(await banco.get(MARCO_INI)) || null;
    if (marcoIni && de < diaUTC(marcoIni)) de = diaUTC(marcoIni);
    if (de > ate) de = ate;
  }
  const todosSegs = (await banco.smembers(marco ? 'msegs' : 'segs')) || [];
  const incluiSegmento = (s) => {
    if (marco !== s.startsWith(MARCO)) return false;
    const [o, d] = (marco ? s.slice(MARCO.length) : s).split('.');
    const okO = origem === 'todos' ? o !== 'qa' : o === origem;
    return okO && (disp === 'todos' || GRUPOS_APARELHO[disp].includes(d));
  };
  const segs = todosSegs.map(String).filter(incluiSegmento).sort();
  const dias = listaDias(de, ate);

  const eco = economico();
  const base = { periodo: { de, ate, hoje }, origem, disp, segs, marco, marcoIni, economico: eco };
  if (q.jogo === 'five-dawns') {
    const leitura = lote(banco);
    const i = leitura.cmd('zrange', ULTIMO_EVENTO_FIVE_DAWNS, 0, -1, { withScores: true });
    const eventos = pares((await leitura.exec())[i]);
    base.ultimoEventoEm = eventos.reduce((ultimo, [seg, t]) => incluiSegmento(seg) ? Math.max(ultimo, t) : ultimo, 0) || null;
  }
  if (!segs.length) return { ...base, vazio: true, dias: [], total: null, missoes: [], erros: [], errosCont: {} };

  const ch = (nome, d) => segs.map((s) => `${s}:${nome}:${d}`);
  const L = lote(banco);
  const porDia = dias.map((d) => {
    const jogadoresSet = L.uniao(ch('pl', d));
    const novosSet = L.uniao(ch('novo', d));
    const voltaramSet = L.diff(jogadoresSet.t, novosSet.t);
    const x = {
      plays: L.uniao(ch('plays', d)).i,
      jogadores: jogadoresSet.i,
      novos: novosSet,
      voltaram: voltaramSet,
      jogando: L.uniao(ch('jog', d)).i,
      marcos: MARCOS.map((m) => L.uniao(ch('f' + m, d)).i),
      crc: L.uniao(ch('crc', d)).i, crj: L.uniao(ch('crj', d)).i,
      carga: segs.map((s) => L.cmd('zrange', `${s}:carga:${d}`, 0, -1, { withScores: true })),
      pt: segs.map((s) => L.cmd('zrange', `${s}:pt:${d}`, 0, -1, { withScores: true })),
      // modo econômico: missões e erros não são gravados, então nem lê
      mi: eco ? [] : segs.map((s) => L.cmd('hgetall', `${s}:mi:${d}`)),
      errc: eco ? [] : segs.map((s) => L.cmd('hgetall', `${s}:errc:${d}`)),
    };
    // retenção da coorte deste dia: só com o dia de volta já completo (o D1 "leva um dia a mais")
    for (const [k, n] of [['d1', 1], ['d7', 7]]) {
      const volta = somaDias(d, n);
      if (volta < hoje) {
        const b = L.uniao(ch('pl', volta));
        x[k] = L.inter(x.novos.t, b.t);
      }
    }
    return x;
  });
  // distintos no período inteiro (um jogador que volta em vários dias conta uma vez)
  const todos = (nome) => L.uniao(dias.flatMap((d) => ch(nome, d))).i;
  const per = {
    jogadores: todos('pl'), novos: todos('novo'), jogando: todos('jog'),
    voltaram: L.uniao(porDia.map((x) => x.voltaram.t)).i,
    marcos: MARCOS.map((m) => todos('f' + m)), crcu: todos('crcu'), crju: todos('crju'),
  };
  const errosLista = eco ? [] : segs.map((s) => L.cmd('lrange', `${s}:erros`, 0, 199));
  const r = await L.exec();
  const v = (i) => Number(r[i] || 0);

  // ------------------------------------------------------------------ por dia
  const missoesSoma = {};
  const errosCont = {};
  const tempos = [], cargas = [];
  let somaPt = 0, playsTot = 0, aberturasTot = 0, crcTot = 0, crjTot = 0;
  let coorte1 = 0, volta1 = 0, coorte7 = 0, volta7 = 0, jogDia = 0, novosDia = 0;
  const playsMarco = MARCOS.map(() => 0);
  const linhas = dias.map((d, j) => {
    const x = porDia[j];
    const carga = new Map(), pt = new Map();
    for (const i of x.carga) for (const [m, s] of pares(r[i])) carga.set(m, s);
    for (const i of x.pt) for (const [m, s] of pares(r[i])) pt.set(m, s);
    // play = começou depois do carregamento (Data Dictionary); sem tempo registrado conta 0 s
    const ids = new Set([...carga.keys(), ...pt.keys()]);
    let soma = 0;
    const tDia = [];
    for (const id of ids) { const s = pt.get(id) || 0; soma += s; tDia.push(s); }
    const cDia = [...carga.values()].filter((ms) => ms > 0);
    const marcosPlays = MARCOS.map((m) => tDia.filter((s) => s >= m).length);
    // plays = só as que terminaram de carregar (Data Dictionary: a play começa no fim do carregamento);
    // aberturas = páginas do jogo abertas, incluindo quem saiu ou recarregou durante o carregamento
    const aberturas = v(x.plays), plays = ids.size, jogadores = v(x.jogadores), novos = v(x.novos.i);
    const linha = {
      dia: d, plays, aberturas, jogadores, novos, jogando: v(x.jogando),
      voltaram: v(x.voltaram.i),
      tempoMedio: ids.size ? soma / ids.size : null,
      tempoMediana: mediana(tDia),
      jogadores1min: v(x.marcos[0]),
      conversao: pct(v(x.marcos[0]), jogadores),
      cargaMedia: cDia.length ? cDia.reduce((a, b) => a + b, 0) / cDia.length : null,
      crashCarga: v(x.crc), crashJogo: v(x.crj),
      d1: x.d1 !== undefined ? { coorte: novos, voltaram: v(x.d1), taxa: pct(v(x.d1), novos) } : null,
      d7: x.d7 !== undefined ? { coorte: novos, voltaram: v(x.d7), taxa: pct(v(x.d7), novos) } : null,
      marcosJogadores: x.marcos.map(v), marcosPlays,
    };
    somaPt += soma; playsTot += plays; aberturasTot += aberturas; crcTot += linha.crashCarga; crjTot += linha.crashJogo;
    jogDia += jogadores; novosDia += novos;
    tempos.push(...tDia); cargas.push(...cDia);
    marcosPlays.forEach((n, i) => { playsMarco[i] += n; });
    if (linha.d1) { coorte1 += novos; volta1 += linha.d1.voltaram; }
    if (linha.d7) { coorte7 += novos; volta7 += linha.d7.voltaram; }
    for (const i of x.mi) for (const [f, n] of Object.entries(r[i] || {})) missoesSoma[f] = (missoesSoma[f] || 0) + Number(n);
    for (const i of x.errc) for (const [f, n] of Object.entries(r[i] || {})) errosCont[f] = (errosCont[f] || 0) + Number(n);
    return linha;
  });

  const jogadores = v(per.jogadores);
  const voltaram = v(per.voltaram);
  const total = {
    plays: playsTot,
    aberturas: aberturasTot,
    jogadores,
    novos: v(per.novos),
    voltaram,
    voltaramPct: pct(voltaram, jogadores),
    jogando: v(per.jogando),
    tempoMedio: playsTot ? somaPt / playsTot : null,
    tempoMediana: mediana(tempos),
    conversao: pct(v(per.marcos[0]), jogadores),
    funil: [
      { passo: 'Abriram o jogo (carregamento começou)', jogadores },
      { passo: 'Carregamento terminou (play começou)', jogadores: v(per.jogando) },
      ...MARCOS.map((m, i) => ({ passo: `Jogaram ${m / 60}+ min numa play`, jogadores: v(per.marcos[i]), plays: playsMarco[i] })),
    ],
    d1: { coorte: coorte1, voltaram: volta1, taxa: pct(volta1, coorte1) },
    d7: { coorte: coorte7, voltaram: volta7, taxa: pct(volta7, coorte7) },
    cargaMedia: cargas.length ? cargas.reduce((a, b) => a + b, 0) / cargas.length : null,
    crashCarga: { plays: crcTot, taxa: pct(crcTot, aberturasTot), jogadores: v(per.crcu), jogadoresPct: pct(v(per.crcu), jogadores) },
    crashJogo: { plays: crjTot, taxa: pct(crjTot, playsTot), jogadores: v(per.crju), jogadoresPct: pct(v(per.crju), jogadores) },
    // soma dos dias (um jogador conta em cada dia que jogou) — base do "voltaram" diário
    jogadoresDia: jogDia, novosDia,
  };

  if (q.jogo === 'five-dawns') {
    const leitura = lote(banco);
    const indices = PASSOS_FIVE_DAWNS.map((passo) => leitura.uniao(dias.flatMap((d) => segs.map((seg) => `${seg}:ps:${d}:${passo}`))).i);
    const porAparelho = Object.keys(GRUPOS_APARELHO).map((aparelho) => {
      const grupo = segs.filter((seg) => GRUPOS_APARELHO[aparelho].includes(aparelhoDoSeg(seg)));
      const contar = (nome) => grupo.length ? leitura.uniao(dias.flatMap((d) => grupo.map((seg) => `${seg}:${nome}:${d}`))).i : null;
      return { aparelho, jogadores: contar('pl'), minuto: contar('f' + MARCOS[0]), colunas: grupo.map((seg) => segs.indexOf(seg)) };
    });
    // tempos de cada ação por modo, guardando o segmento (o aparelho é o fim do nome dele)
    const temposAcoes = MODOS_FIVE_DAWNS.map((modo) => ACOES_FIVE_DAWNS.map((passo) =>
      dias.flatMap((d) => segs.map((seg) => ({ seg, i: leitura.cmd('zrange', `${seg}:inicio:${d}:${modo}:${passo}`, 0, -1, { withScores: true }) })))));
    const causasLidas = MODOS_FIVE_DAWNS.map((modo) => COM_CAUSA.map((passo) =>
      dias.flatMap((d) => segs.map((seg) => leitura.cmd('hgetall', `${seg}:causa:${d}:${modo}:${passo}`)))));
    const fpsLidas = dias.flatMap((d) => segs.map((seg) => leitura.cmd('zrange', `${seg}:fpsp:${d}`, 0, -1, { withScores: true })));
    const dados = await leitura.exec();
    const funilFiveDawns = Object.fromEntries(PASSOS_FIVE_DAWNS.map((passo, i) => [passo, Number(dados[indices[i]] || 0)]));
    const aparelhos = porAparelho.map(({ aparelho, jogadores, minuto, colunas }) => {
      let plays = 0, soma = 0;
      for (const linha of porDia) {
        const carga = new Set(), pt = new Map();
        for (const i of colunas) {
          for (const [id] of pares(r[linha.carga[i]])) carga.add(id);
          for (const [id, segundos] of pares(r[linha.pt[i]])) pt.set(id, segundos);
        }
        plays += new Set([...carga, ...pt.keys()]).size;
        for (const segundos of pt.values()) soma += segundos;
      }
      const totalJogadores = Number(dados[jogadores] || 0);
      const convertidos = Number(dados[minuto] || 0);
      return { aparelho, jogadores: totalJogadores, convertidos, plays, conversao: pct(convertidos, totalJogadores), tempoMedio: pct(soma, plays) };
    });
    // play -> ms de cada ação, por modo (1ª vez da play; uma play fica num só segmento)
    const porPlay = MODOS_FIVE_DAWNS.map((_, i) => ACOES_FIVE_DAWNS.map((_, j) => {
      const m = new Map();
      for (const { seg, i: k } of temposAcoes[i][j]) for (const [play, ms] of pares(dados[k])) if (!m.has(play)) m.set(play, { ms, seg });
      return m;
    }));
    const primeirosTempos = Object.fromEntries(MODOS_FIVE_DAWNS.map((modo, i) => [
      modo, Object.fromEntries(ACOES_FIVE_DAWNS.map((passo, j) => {
        const amostras = [...porPlay[i][j].values()].map(({ ms }) => ms / 1000);
        return [passo, { mediana: mediana(amostras), amostras: amostras.length }];
      }))
    ]));
    // causas do 1º dano e da 1ª morte, somando dias e segmentos
    const causas = Object.fromEntries(MODOS_FIVE_DAWNS.map((modo, i) => [modo, Object.fromEntries(COM_CAUSA.map((passo, j) => {
      const soma = {};
      for (const k of causasLidas[i][j]) for (const [causa, n] of Object.entries(dados[k] || {})) soma[causa] = (soma[causa] || 0) + Number(n || 0);
      return [passo, soma];
    }))]));
    // da pistola do policial ao 1º tiro, por aparelho (História): mede se o jogador sabe trocar de item
    const h = MODOS_FIVE_DAWNS.indexOf('historia');
    const pistolas = porPlay[h][ACOES_FIVE_DAWNS.indexOf('pistola')], tiros = porPlay[h][ACOES_FIVE_DAWNS.indexOf('atirou')];
    const pistolaTiro = Object.keys(GRUPOS_APARELHO).map((aparelho) => {
      let pegaram = 0, atiraram = 0;
      const espera = [];
      for (const [play, { ms, seg }] of pistolas) {
        if (!GRUPOS_APARELHO[aparelho].includes(aparelhoDoSeg(seg))) continue;
        pegaram++;
        const tiro = tiros.get(play);
        if (tiro && tiro.ms >= ms) { atiraram++; espera.push((tiro.ms - ms) / 1000); }
      }
      return { aparelho, pegaram, atiraram, taxa: pct(atiraram, pegaram), mediana: mediana(espera) };
    });
    // tempo de play de quem dirigiu x quem não dirigiu, por aparelho: a mesma play liga o tempo (pt) às ações (inicio).
    // "Sem ação" junta quem não fez nada registrado, incluindo quem nem começou a partida (a partida não é gravada por play).
    const tempoPlay = new Map();
    for (const linha of porDia) for (let c = 0; c < segs.length; c++) {
      for (const [id] of pares(r[linha.carga[c]])) if (!tempoPlay.has(id)) tempoPlay.set(id, { s: 0, seg: segs[c] });
      for (const [id, s] of pares(r[linha.pt[c]])) tempoPlay.set(id, { s: Math.max(Number(s) || 0, tempoPlay.get(id)?.s || 0), seg: segs[c] });
    }
    const dirigiram = new Set(), agiram = new Set();
    porPlay.forEach((acoes) => acoes.forEach((m, j) => { for (const play of m.keys()) { agiram.add(play); if (ACOES_FIVE_DAWNS[j] === 'dirigiu') dirigiram.add(play); } }));
    const grupoTempo = (lista) => ({ plays: lista.length, mediana: mediana(lista), media: lista.length ? lista.reduce((a, b) => a + b, 0) / lista.length : null, cincoMin: pct(lista.filter((x) => x >= 300).length, lista.length) });
    const dirigiuTempo = Object.keys(GRUPOS_APARELHO).map((aparelho) => {
      const g = { dirigiu: [], semDirigir: [], semAcao: [] };
      for (const [play, { s, seg }] of tempoPlay) {
        if (!GRUPOS_APARELHO[aparelho].includes(aparelhoDoSeg(seg))) continue;
        g[dirigiram.has(play) ? 'dirigiu' : agiram.has(play) ? 'semDirigir' : 'semAcao'].push(s);
      }
      return { aparelho, dirigiu: grupoTempo(g.dirigiu), semDirigir: grupoTempo(g.semDirigir), semAcao: grupoTempo(g.semAcao) };
    });
    // tempo de play por faixa de FPS dos primeiros 5 s jogando (evento perf, 1 por play), por aparelho
    const fpsPlay = new Map();
    for (const k of fpsLidas) for (const [play, f] of pares(dados[k])) if (!fpsPlay.has(play)) fpsPlay.set(play, 'f' + Number(f));
    const fpsTempo = Object.keys(GRUPOS_APARELHO).map((aparelho) => {
      const g = { f20: [], f40: [], f60: [] };
      for (const [play, { s, seg }] of tempoPlay) {
        const fb = fpsPlay.get(play);
        if (fb in g && GRUPOS_APARELHO[aparelho].includes(aparelhoDoSeg(seg))) g[fb].push(s);
      }
      return { aparelho, ...Object.fromEntries(Object.entries(g).map(([fb, l]) => [fb, grupoTempo(l)])) };
    });
    return { ...base, vazio: false, dias: linhas, total, funilFiveDawns, aparelhos, primeirosTempos, causas, pistolaTiro, dirigiuTempo, fpsTempo, missoes: [], erros: [], errosCont: {} };
  }

  // ------------------------------------------------------------------ missões
  const chaves = {};
  for (const [f, n] of Object.entries(missoesSoma)) {
    const [modo, tipo, df, campo] = f.split('|');
    const id = `${modo}|${tipo}|${df}`;
    (chaves[id] ||= { modo, tipo, df })[campo] = n;
  }
  const idsMissao = Object.keys(chaves);
  const tipos = [...new Set(Object.values(chaves).map((c) => `${c.modo}|${c.tipo}`))];
  const L2 = lote(banco);
  const distDif = idsMissao.map((id) => ({
    id,
    ini: L2.uniao(dias.flatMap((d) => segs.map((s) => `${s}:mjd:${d}:${id}`))).i,
    ok: L2.uniao(dias.flatMap((d) => segs.map((s) => `${s}:mokd:${d}:${id}`))).i,
  }));
  const distLegado = tipos.map((t) => ({
    t,
    ini: L2.uniao(dias.flatMap((d) => segs.map((s) => `${s}:mj:${d}:${t}`))).i,
    ok: L2.uniao(dias.flatMap((d) => segs.map((s) => `${s}:mok:${d}:${t}`))).i,
  }));
  const r2 = await L2.exec();
  const jogadoresPorDif = Object.fromEntries(distDif.map((x) => [x.id, { comecaram: Number(r2[x.ini] || 0), venceram: Number(r2[x.ok] || 0) }]));
  const jogadoresLegado = Object.fromEntries(distLegado.map((x) => [x.t, { comecaram: Number(r2[x.ini] || 0), venceram: Number(r2[x.ok] || 0) }]));
  const missoes = Object.values(chaves).map((c) => {
    const id = `${c.modo}|${c.tipo}|${c.df}`;
    const fim = ['ok', 'falha', 'morte', 'abandono'].reduce((a, k) => a + (c[k] || 0), 0);
    const seg = ['ok', 'falha', 'morte', 'abandono'].reduce((a, k) => a + (c['s_' + k] || 0), 0);
    const baseVitoria = Math.max(c.ini || 0, fim);
    // O conjunto por dificuldade (mjd/mokd) só existe desde 10/12/2026; o conjunto por
    // modo|tipo (mj/mok) existe desde o início. Quando o modo|tipo só tem uma dificuldade
    // (prólogo, patrulha), os dois medem a mesma coisa e o legado cobre o período inteiro:
    // usar o maior evita "859 tentativas para 22 jogadores" em períodos que cruzam 10/12.
    const porDif = jogadoresPorDif[id];
    const legado = jogadoresLegado[`${c.modo}|${c.tipo}`] || null;
    const unicaDif = idsMissao.filter((x) => x.startsWith(`${c.modo}|${c.tipo}|`)).length === 1;
    const temPorDif = porDif && (porDif.comecaram > 0 || porDif.venceram > 0);
    const jogadoresLinha = unicaDif && legado
      ? {
        comecaram: Math.max(legado.comecaram, porDif?.comecaram || 0),
        venceram: Math.max(legado.venceram, porDif?.venceram || 0),
      }
      : temPorDif ? porDif : legado;
    return {
      modo: c.modo, tipo: c.tipo, dificuldade: c.df,
      comecou: c.ini || 0, terminou: fim,
      ok: c.ok || 0, falha: c.falha || 0, morte: c.morte || 0, abandono: c.abandono || 0,
      vitoria: pct(c.ok || 0, baseVitoria),
      tempoMedio: fim ? seg / fim : null,
      tempoMedioOk: c.ok ? (c.s_ok || 0) / c.ok : null,
      mortes: c.mortes || 0,
      jogadores: jogadoresLinha,
    };
  });

  // ------------------------------------------------- começo do jogo e desempenho
  // (modo econômico: passos, FPS e missões não são gravados; nem lê)
  if (eco) return { ...base, vazio: false, dias: linhas, total, missoes, erros: [], errosCont: {}, comeco: null, desempenho: null };
  // Jogadores distintos no período em cada passo: telas iniciais e etapas do prólogo,
  // e o prólogo cruzado com a faixa de FPS em voo (evento "perf", 1x por play).
  const L3 = lote(banco);
  const uni = (f) => L3.uniao(dias.flatMap((d) => segs.map((s) => f(s, d))));
  const passosU = PASSOS.map((n) => uni((s, d) => `${s}:ps:${d}:${n}`).i);
  const proIni = uni((s, d) => `${s}:mj:${d}:prologo|STRAGGLER`);
  const proOk = uni((s, d) => `${s}:mok:${d}:prologo|STRAGGLER`);
  const faixasU = FAIXAS_FPS.map((fb) => {
    const u = uni((s, d) => `${s}:fps:${d}:${fb}`);
    return { fb, i: u.i, ini: L3.inter(u.t, proIni.t), ok: L3.inter(u.t, proOk.t) };
  });
  const semGpuI = uni((s, d) => `${s}:sw:${d}`).i;
  const niveisH = dias.flatMap((d) => segs.map((s) => L3.cmd('hgetall', `${s}:q:${d}`)));
  const origensH = dias.flatMap((d) => segs.map((s) => L3.cmd('hgetall', `${s}:qo:${d}`)));
  const r3 = await L3.exec();
  const v3 = (i) => Number(r3[i] || 0);
  const niveis = Object.fromEntries(NIVEIS.map((q) => [q, 0]));
  for (const i of niveisH) for (const [q, n] of Object.entries(r3[i] || {})) if (q in niveis) niveis[q] += Number(n);
  // plays por "nível|origem|faixa FPS" e "lm|faixa do teste do Leve|faixa FPS"
  const origensNivel = {};
  for (const i of origensH) for (const [f, n] of Object.entries(r3[i] || {})) origensNivel[f] = (origensNivel[f] || 0) + Number(n);
  const comeco = {
    carregaram: v(per.jogando),
    passos: Object.fromEntries(PASSOS.map((n, j) => [n, v3(passosU[j])])),
    prologoComecou: v3(proIni.i),
    prologoVenceu: v3(proOk.i),
  };
  const desempenho = {
    faixas: faixasU.map((x) => ({
      faixa: x.fb, jogadores: v3(x.i), prologoComecou: v3(x.ini), prologoVenceu: v3(x.ok),
      prologoTaxa: pct(v3(x.ok), v3(x.ini)),
    })),
    niveis, // plays por nível gráfico (1 evento "perf" por play)
    origensNivel,
    semGpu: v3(semGpuI),
  };

  const t0 = Date.parse(de), t1 = Date.parse(ate) + 864e5;
  const erros = errosLista
    .flatMap((i) => (r[i] || []).map((e) => { try { return typeof e === 'string' ? JSON.parse(e) : e; } catch { return { m: String(e) }; } }))
    .filter((e) => e && e.t >= t0 && e.t < t1)
    .sort((a, b) => b.t - a.t)
    .slice(0, 50);

  return { ...base, vazio: false, dias: linhas, total, missoes, erros, errosCont, comeco, desempenho };
}
