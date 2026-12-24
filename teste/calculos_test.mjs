// Testa os cálculos do painel com dados conhecidos: na cópia em memória e, se houver
// redis-server instalado, num Redis de verdade usando o cliente @upstash/redis real.
//   cd painel && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Redis } from '@upstash/redis';
import { memoria } from '../lib/banco.js';
import { gravarEvento, MARCO_DIA } from '../lib/eventos.js';
import { calcularResumo, resumoDe, somaDias } from '../lib/resumo.js';
import { firebase } from '../lib/firebase.js';
import { subirRtdbFalso } from './rtdb-falso.mjs';
import { subirShim } from './redis-shim.mjs';

// Os testes de cálculo usam o modo completo (com missões, passos e FPS); o econômico tem teste próprio.
process.env.PAINEL_COMPLETO = '1';

const T = (iso) => Date.parse(iso);
const D1 = '2026-12-01T12:00:00Z', D2 = '2026-12-02T12:00:00Z', D3 = '2026-12-03T12:00:00Z';
// jogadores: A e B novos na CrazyGames (pc); C já jogava (antigo), fora da CrazyGames
const ev = (u, o, p, e, x = {}, a = false) => ({ v: 1, u, o, d: 'pc', a, p, e, ...x });
const A = 'aaaaaaaa1', B = 'bbbbbbbb1', C = 'cccccccc1';

async function popular(b) {
  const g = (d, t) => gravarEvento(b, d, T(t));
  // dia 1 ------------------------------------------------------------
  await g(ev(A, 'cg', 'pplaya01', 'abriu'), D1);
  await g(ev(A, 'cg', 'pplaya01', 'carregou', { ms: 3000 }), D1);
  await g(ev(A, 'cg', 'pplaya01', 'tempo', { s: 60 }), D1);
  await g(ev(A, 'cg', 'pplaya01', 'tempo', { s: 90 }), D1);
  await g(ev(A, 'cg', 'pplaya01', 'missao', { k: 'ini', m: 'prologo', t: 'STRAGGLER', df: 'STANDARD' }), D1);
  await g(ev(A, 'cg', 'pplaya01', 'missao', { k: 'fim', m: 'prologo', t: 'STRAGGLER', df: 'STANDARD', r: 'ok', s: 80, mo: 0 }), D1);
  // A recarregou a página no meio do jogo: crash de jogo da play 1, e começa a play 4
  await g(ev(A, 'cg', 'pplaya04', 'crash', { pp: 'pplaya01', f: 'jogo' }), D1);
  await g(ev(A, 'cg', 'pplaya04', 'abriu'), D1);
  await g(ev(A, 'cg', 'pplaya04', 'carregou', { ms: 1000 }), D1);
  await g(ev(A, 'cg', 'pplaya04', 'tempo', { s: 65 }), D1);

  // A abriu de novo, recarregou durante o carregamento (crash de carga) e fechou antes de carregar:
  // 2 aberturas, nenhuma play
  await g(ev(A, 'cg', 'pplaya06', 'abriu'), D1);
  await g(ev(A, 'cg', 'pplaya07', 'crash', { pp: 'pplaya06', f: 'carga' }), D1);
  await g(ev(A, 'cg', 'pplaya07', 'abriu'), D1);

  // B: o 'carregou' chega antes do 'abriu' (sendBeacon não garante ordem)
  await g(ev(B, 'cg', 'pplayb02', 'carregou', { ms: 5000 }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'abriu'), D1);
  await g(ev(B, 'cg', 'pplayb02', 'tempo', { s: 30 }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'tempo', { s: 700 }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'tempo', { s: 600 }), D1); // atrasado: não pode baixar o tempo
  await g(ev(B, 'cg', 'pplayb02', 'missao', { k: 'ini', m: 'prologo', t: 'STRAGGLER', df: 'STANDARD' }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'missao', { k: 'fim', m: 'prologo', t: 'STRAGGLER', df: 'STANDARD', r: 'morte', s: 40, mo: 1 }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'missao', { k: 'ini', m: 'missao', t: 'RESCUE', df: 'STANDARD' }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'missao', { k: 'fim', m: 'missao', t: 'RESCUE', df: 'STANDARD', r: 'abandono', s: 100, mo: 0 }), D1);

  // começo do jogo: A e B viram o menu e decolaram; só A chegou perto e acertou o bombardeiro
  for (const n of ['menu', 'decolagem', 'emvoo', 'voo', 'virar']) {
    await g(ev(A, 'cg', 'pplaya01', 'passo', { n }), D1);
    await g(ev(B, 'cg', 'pplayb02', 'passo', { n }), D1);
  }
  await g(ev(A, 'cg', 'pplaya01', 'passo', { n: 'virar' }), D1); // repetido: conta 1
  await g(ev(A, 'cg', 'pplaya01', 'passo', { n: 'perto' }), D1);
  await g(ev(A, 'cg', 'pplaya01', 'passo', { n: 'acertou' }), D1);
  // FPS em voo: A fluido (venceu o prólogo), B travando (morreu)
  await g(ev(A, 'cg', 'pplaya01', 'perf', { fb: 'f60', q: 'HIGH', sw: false, qo: 'carga', lm: 5 }), D1);
  await g(ev(B, 'cg', 'pplayb02', 'perf', { fb: 'f20', q: 'ULTRA_LOW', sw: true, qo: 'soft', lm: null }), D1);

  // C: antigo, fora da CrazyGames, fechou logo
  await g(ev(C, 'fora', 'pplayc03', 'abriu', {}, true), D1);
  await g(ev(C, 'fora', 'pplayc03', 'carregou', { ms: 2000 }, true), D1);
  await g(ev(C, 'fora', 'pplayc03', 'tempo', { s: 0 }, true), D1);

  // dia 2 ------------------------------------------------------------
  // a play 2 de B atravessou a meia-noite: o tempo final ainda conta no dia 1
  await g(ev(B, 'cg', 'pplayb02', 'tempo', { s: 720 }), D2);
  // A voltou no dia seguinte
  await g(ev(A, 'cg', 'pplaya05', 'abriu'), D2);
  await g(ev(A, 'cg', 'pplaya05', 'carregou', { ms: 2000 }), D2);
  await g(ev(A, 'cg', 'pplaya05', 'tempo', { s: 120 }), D2);

  // lixo: deve ser recusado
  assert.equal(await g({ v: 1, u: 'x', o: 'cg', d: 'pc', p: 'pplaya09', e: 'abriu' }, D2), false);
  assert.equal(await g(ev(A, 'cg', 'pplaya05', 'tempo', { s: -5 }), D2), false);
  assert.equal(await g(ev(A, 'zz', 'pplaya05', 'abriu'), D2), false);
  assert.equal(await g(ev(A, 'cg', 'pplaya05', 'passo', { n: 'qualquer' }), D2), false);
  assert.equal(await g(ev(A, 'cg', 'pplaya05', 'perf', { fb: 'f99', q: 'HIGH' }), D2), false);
}

async function verificar(b) {
  await popular(b);

  // ---------------------------------------------------------------- só CrazyGames, dia 1
  const r = await resumoDe(b, { de: '2026-12-01', ate: '2026-12-01', origem: 'cg' }, T(D3));
  const d = r.dias[0];
  assert.equal(d.plays, 3, 'plays carregadas (A1, A4, B2)');
  assert.equal(d.aberturas, 5, 'aberturas (A1, A4, A6, A7, B2)');
  assert.equal(d.jogadores, 2);
  assert.equal(d.novos, 2);
  // tempos 90 + 65 + 720 = 875 em 3 plays
  assert.equal(d.tempoMedio, 875 / 3);
  assert.equal(d.tempoMediana, 90);
  assert.equal(d.conversao, 1, 'A e B jogaram 1+ min');
  assert.equal(d.cargaMedia, (3000 + 1000 + 5000) / 3);
  assert.equal(d.crashJogo, 1);
  assert.equal(d.crashCarga, 1);
  assert.deepEqual(d.d1, { coorte: 2, voltaram: 1, taxa: 0.5 });
  assert.equal(d.d7, null, 'D7 ainda não completo');
  assert.deepEqual(d.marcosJogadores, [2, 1, 1, 0, 0]);
  assert.deepEqual(d.marcosPlays, [3, 1, 1, 0, 0]);
  const t = r.total;
  assert.equal(t.plays, 3);
  assert.equal(t.aberturas, 5);
  assert.equal(t.crashJogo.taxa, 1 / 3, '1 recarga em 3 plays');
  assert.equal(t.crashCarga.taxa, 1 / 5, '1 recarga em 5 aberturas');
  assert.equal(t.crashCarga.jogadores, 1);
  assert.equal(t.crashJogo.jogadores, 1);
  assert.equal(t.voltaramPct, 0);

  const pro = r.missoes.find((m) => m.modo === 'prologo');
  assert.equal(pro.comecou, 2);
  assert.equal(pro.ok, 1);
  assert.equal(pro.morte, 1);
  assert.equal(pro.vitoria, 0.5);
  assert.equal(pro.tempoMedio, 60);
  assert.equal(pro.mortes, 1);
  assert.deepEqual(pro.jogadores, { comecaram: 2, venceram: 1 });
  const res = r.missoes.find((m) => m.tipo === 'RESCUE');
  assert.equal(res.abandono, 1);

  // começo do jogo e desempenho
  assert.equal(r.comeco.carregaram, 2);
  assert.equal(r.comeco.passos.menu, 2);
  assert.equal(r.comeco.passos.virar, 2);
  assert.equal(r.comeco.passos.perto, 1);
  assert.equal(r.comeco.passos.acertou, 1);
  assert.equal(r.comeco.passos.achar, 0);
  assert.equal(r.comeco.prologoComecou, 2);
  assert.equal(r.comeco.prologoVenceu, 1);
  const f20 = r.desempenho.faixas.find((x) => x.faixa === 'f20');
  const f60 = r.desempenho.faixas.find((x) => x.faixa === 'f60');
  assert.deepEqual([f20.jogadores, f20.prologoComecou, f20.prologoVenceu, f20.prologoTaxa], [1, 1, 0, 0]);
  assert.deepEqual([f60.jogadores, f60.prologoComecou, f60.prologoVenceu, f60.prologoTaxa], [1, 1, 1, 1]);
  assert.equal(r.desempenho.niveis.ULTRA_LOW, 1);
  assert.equal(r.desempenho.niveis.HIGH, 1);
  assert.equal(r.desempenho.semGpu, 1);
  assert.deepEqual(r.desempenho.origensNivel, { 'HIGH|carga|f60': 1, 'lm|a8|f60': 1, 'ULTRA_LOW|soft|f20': 1 });

  // ---------------------------------------------------------------- todos, dias 1 e 2
  const r2 = await resumoDe(b, { de: '2026-12-01', ate: '2026-12-02', origem: 'todos' }, T(D3));
  assert.equal(r2.total.jogadores, 3, 'A, B e C (distintos no período)');
  assert.equal(r2.total.novos, 2, 'C já jogava antes');
  assert.equal(r2.total.plays, 5);
  assert.equal(r2.total.aberturas, 7);
  assert.equal(r2.total.voltaram, 2, 'A voltou no dia 2 e C já jogava antes');
  assert.equal(r2.total.voltaramPct, 2 / 3);
  // tempos: 90, 65, 720, 0, 120 em 5 plays
  assert.equal(r2.total.tempoMedio, (90 + 65 + 720 + 0 + 120) / 5);
  assert.equal(r2.total.conversao, 2 / 3);
  assert.equal(r2.dias[1].jogadores, 1);
  assert.equal(r2.dias[1].novos, 0);
  assert.equal(r2.dias[1].voltaram, 1);
  assert.deepEqual(r2.total.d1, { coorte: 2, voltaram: 1, taxa: 0.5 }, 'o dia 2 ainda não tem D1 completo');

  // só CrazyGames nos dias 1 e 2: todos começaram na janela, mas A voltou no dia 2 => 50% (nunca 0%)
  const rCg2 = await resumoDe(b, { de: '2026-12-01', ate: '2026-12-02', origem: 'cg' }, T(D3));
  assert.equal(rCg2.total.jogadores, 2);
  assert.equal(rCg2.total.novos, 2);
  assert.equal(rCg2.total.voltaram, 1);
  assert.equal(rCg2.total.voltaramPct, 0.5);

  // ---------------------------------------------------------------- fora da CrazyGames
  const r3 = await resumoDe(b, { de: '2026-12-01', ate: '2026-12-02', origem: 'fora' }, T(D3));
  assert.equal(r3.total.jogadores, 1);
  assert.equal(r3.total.tempoMedio, 0);
  assert.equal(r3.total.novos, 0);

  // sem dados
  const r4 = await resumoDe(b, { origem: 'qa' }, T(D3));
  assert.equal(r4.vazio, true);
}

test('cálculos com o banco em memória', async () => {
  await verificar(memoria());
});

const temRedis = spawnSync('redis-server', ['--version']).status === 0;
test('cálculos num Redis de verdade (cliente @upstash/redis)', { skip: !temRedis && 'redis-server não instalado' }, async () => {
  const porta = 16379 + Math.floor(Math.random() * 1000);
  const srv = spawn('redis-server', ['--port', String(porta), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
  try {
    await new Promise((ok) => setTimeout(ok, 400));
    const shim = await subirShim(porta);
    try {
      await verificar(new Redis({ url: shim.url, token: 'teste', enableTelemetry: false }));
    } finally {
      shim.fechar();
    }
  } finally {
    srv.kill();
  }
});

test('cálculos no Firebase Realtime Database (imitação da API REST)', async () => {
  const srv = await subirRtdbFalso();
  try {
    await verificar(firebase({ url: srv.url, token: 'owner' }));
    const d = srv.dados();
    assert.ok(d.g.v['pd:pplaya01'], 'pd fica nas chaves globais');
    assert.ok(d.d['2026-12-01'].zg, 'tempo de play como zset "só aumenta"');
  } finally {
    srv.fechar();
  }
});

test('cálculos no emulador do Firebase', { skip: !process.env.FIREBASE_EMU_URL && 'FIREBASE_EMU_URL não definido' }, async () => {
  const url = process.env.FIREBASE_EMU_URL;
  const ns = new URL(url).searchParams.get('ns');
  const b = firebase({ url, token: 'owner' });
  await fetch(`${new URL(url).origin}/.json?ns=${ns}&access_token=owner`, { method: 'DELETE' });
  await verificar(b);
});

// Antes de 10/12/2026 o servidor não gravava o conjunto de jogadores por dificuldade (mjd/mokd),
// só o por modo|tipo (mj/mok). Num período que cruza essa data, a linha do prólogo não pode
// contar só os jogadores dos dias novos.
test('jogadores da missão em período que cruza dias sem o conjunto por dificuldade', async () => {
  const b = memoria();
  const g = (d, t) => gravarEvento(b, d, T(t));
  const pro = { m: 'prologo', t: 'STRAGGLER', df: 'STANDARD' };
  for (const [u, p] of [[A, 'pplaya01'], [B, 'pplayb01']]) {
    await g(ev(u, 'cg', p, 'abriu'), D1);
    await g(ev(u, 'cg', p, 'carregou', { ms: 3000 }), D1);
    await g(ev(u, 'cg', p, 'missao', { k: 'ini', ...pro }), D1);
    await g(ev(u, 'cg', p, 'missao', { k: 'fim', ...pro, r: 'ok', s: 60, mo: 0 }), D1);
  }
  await g(ev(C, 'cg', 'pplayc01', 'abriu'), D2);
  await g(ev(C, 'cg', 'pplayc01', 'carregou', { ms: 3000 }), D2);
  await g(ev(C, 'cg', 'pplayc01', 'missao', { k: 'ini', ...pro }), D2);
  // dia 1 "antigo": apaga os conjuntos por dificuldade
  const segs = await b.smembers('segs');
  const velhas = segs.flatMap((s) => ['mjd', 'mokd'].map((c) => `${s}:${c}:2026-12-01:prologo|STRAGGLER|STANDARD`));
  assert.ok((await b.del(...velhas)) > 0, 'o teste precisa apagar as chaves por dificuldade do dia 1');
  const r = await calcularResumo(b, { de: '2026-12-01', ate: '2026-12-02', origem: 'cg' }, T(D3));
  const linha = r.missoes.find((m) => m.modo === 'prologo');
  assert.equal(linha.comecou, 3);
  assert.deepEqual(linha.jogadores, { comecaram: 3, venceram: 2 });
});

// Marcador: só conta plays criadas no dia dele depois que entrou no ar; a visão normal continua igual.
test('marcador conta do zero só no dia dele e não duplica a visão normal', async () => {
  const b = memoria();
  const g = (d, t) => gravarEvento(b, d, T(t));
  const M1 = MARCO_DIA + 'T15:00:00Z', M2 = somaDias(MARCO_DIA, 1) + 'T12:00:00Z', M3 = somaDias(MARCO_DIA, 2) + 'T12:00:00Z';
  // play "antiga": criada antes do marcador (pd sem o 4º campo), continua mandando eventos depois
  await b.set('pd:pplayc01', `${MARCO_DIA}|cg.pc|${C}`);
  await b.sadd('segs', 'cg.pc');
  await b.sadd(`cg.pc:plays:${MARCO_DIA}`, 'pplayc01');
  await b.sadd(`cg.pc:pl:${MARCO_DIA}`, C);
  await g(ev(C, 'cg', 'pplayc01', 'carregou', { ms: 2000 }), M1);
  await g(ev(C, 'cg', 'pplayc01', 'tempo', { s: 400 }), M1);
  // play nova no dia do marcador
  await g(ev(A, 'cg', 'pplaya01', 'abriu'), M1);
  await g(ev(A, 'cg', 'pplaya01', 'carregou', { ms: 3000 }), M1);
  await g(ev(A, 'cg', 'pplaya01', 'tempo', { s: 90 }), M1);
  // play do dia seguinte: só no painel normal
  await g(ev(B, 'cg', 'pplayb01', 'carregou', { ms: 3000 }), M2);
  await g(ev(B, 'cg', 'pplayb01', 'tempo', { s: 30 }), M2);
  assert.equal(await b.get('pd:pplayb01'), `${somaDias(MARCO_DIA, 1)}|cg.pc|${B}`);

  const normal = await calcularResumo(b, { de: MARCO_DIA, ate: somaDias(MARCO_DIA, 1), origem: 'cg' }, T(M3));
  assert.deepEqual(normal.segs, ['cg.pc']);
  assert.equal(normal.total.jogadores, 3);

  const m = await calcularResumo(b, { de: '2026-11-20', ate: somaDias(MARCO_DIA, 1), origem: 'cg', marco: '1' }, T(M3));
  assert.equal(m.marco, true);
  assert.equal(m.marcoIni, T(M1));
  assert.equal(m.periodo.de, MARCO_DIA, 'o período começa no dia do marcador');
  assert.deepEqual(m.segs, ['m1~cg.pc']);
  assert.equal(m.total.jogadores, 1, 'só a play nova do dia do marcador');

  const vazio = await calcularResumo(memoria(), { marco: '1' }, T(M3));
  assert.equal(vazio.vazio, true);
  assert.equal(vazio.marcoIni, null);
});

// Modo econômico: só Playtime, conversão, funil de tempo, carga e crashes; o resto não gasta comando.
test('modo econômico grava só o essencial e com poucos comandos', async () => {
  process.env.PAINEL_COMPLETO = '0';
  try {
    const b = memoria();
    let cmds = 0;
    const conta = (alvo) => new Proxy(alvo, { get: (o, nome) => (typeof o[nome] === 'function'
      ? (...a) => { if (nome !== 'pipeline' && nome !== 'exec') cmds++; const r = o[nome](...a); return nome === 'pipeline' ? conta(r) : r; }
      : o[nome]) });
    const bc = conta(b);
    const g = (d) => gravarEvento(bc, d, T(D1));
    const pro = { m: 'prologo', t: 'STRAGGLER', df: 'STANDARD' };
    // uma play típica de ~6 min, com tudo o que o jogo manda
    await g(ev(A, 'cg', 'pplaya01', 'abriu'));
    await g(ev(A, 'cg', 'pplaya01', 'carregou', { ms: 3000 }));
    for (const s of [30, 60, 180, 300, 360]) await g(ev(A, 'cg', 'pplaya01', 'tempo', { s }));
    assert.equal(await g(ev(A, 'cg', 'pplaya01', 'missao', { k: 'ini', ...pro })), true);
    await g(ev(A, 'cg', 'pplaya01', 'missao', { k: 'fim', ...pro, r: 'ok', s: 80, mo: 0 }));
    for (const n of ['menu', 'decolagem', 'emvoo', 'voo']) await g(ev(A, 'cg', 'pplaya01', 'passo', { n }));
    await g(ev(A, 'cg', 'pplaya01', 'perf', { fb: 'f60', q: 'LOW' }));
    await g(ev(A, 'cg', 'pplaya01', 'erro', { m: 'x' }));
    assert.ok(cmds <= 40, `uma play de 6 min gastou ${cmds} comandos`);
    // nada de missão/passo/FPS/erro no banco
    assert.equal(await b.hgetall('cg.pc:mi:2026-12-01'), null);
    assert.deepEqual(await b.smembers('cg.pc:ps:2026-12-01:menu'), []);
    assert.deepEqual(await b.smembers('msegs'), [], 'marcador desligado no econômico');

    const r = await calcularResumo(b, { de: '2026-12-01', ate: '2026-12-01', origem: 'cg' }, T(D2));
    assert.equal(r.economico, true);
    assert.equal(r.total.plays, 1);
    assert.equal(r.total.tempoMedio, 360);
    assert.equal(r.total.conversao, 1);
    assert.equal(r.comeco, null);
    assert.deepEqual(r.missoes, []);
  } finally {
    process.env.PAINEL_COMPLETO = '1';
  }
});

test('o Five Dawns usa um histórico próprio no mesmo Firebase', async () => {
  const srv = await subirRtdbFalso();
  try {
    const cfg = { url: srv.url, token: 'owner' };
    const red = firebase(cfg);
    const five = firebase({ ...cfg, namespace: 'five-dawns' });
    const abrir = ev(A, 'cg', 'pplaya01', 'carregou', { ms: 1200 });
    await gravarEvento(red, abrir, T(D1));
    await gravarEvento(red, { ...abrir, e: 'tempo', s: 85 }, T(D1));
    await gravarEvento(five, { ...abrir, jogo: 'five-dawns' }, T(D1));
    await gravarEvento(five, { ...abrir, jogo: 'five-dawns', e: 'tempo', s: 30 }, T(D1));
    const passo = ev(A, 'cg', 'pplaya01', 'passo', { jogo: 'five-dawns' });
    await gravarEvento(five, { ...passo, n: 'partida' }, T(D1));
    await gravarEvento(five, { ...passo, n: 'dirigiu', modo: 'historia', ms: 32000 }, T(D1));
    await gravarEvento(five, { ...passo, n: 'resgate', modo: 'historia', ms: 65000 }, T(D1));
    await gravarEvento(five, { ...passo, n: 'dirigiu', modo: 'sobrevivencia', ms: 4000 }, T(D1));
    await gravarEvento(five, { ...passo, n: 'pistola', modo: 'historia', ms: 40000 }, T(D1));
    await gravarEvento(five, { ...passo, n: 'atirou', modo: 'historia', ms: 52000 }, T(D1));
    await gravarEvento(five, { ...passo, n: 'morte', modo: 'historia', ms: 90000, causa: 'hunger' }, T(D1));
    await gravarEvento(five, { ...passo, n: 'dano', modo: 'historia', ms: 20000, causa: 'novidade' }, T(D1));
    assert.equal(await gravarEvento(five, { ...passo, n: 'abate', modo: 'historia', ms: 1, causa: 'zombie' }, T(D1)), false);
    assert.equal(await gravarEvento(five, { ...passo, n: 'voou', modo: 'historia', ms: 1 }, T(D1)), false);
    await gravarEvento(five, { ...ev(A, 'cg', 'pplaya01', 'perf', { jogo: 'five-dawns' }), fb: 'f20', q: 'LOW', sw: false, qo: 'carga' }, T(D1));

    const q = { de: '2026-12-01', ate: '2026-12-01' };
    const redResumo = await resumoDe(red, q, T(D2));
    const fiveResumo = await resumoDe(five, { ...q, jogo: 'five-dawns' }, T(D2));
    assert.equal(redResumo.total.tempoMedio, 85);
    assert.equal(redResumo.total.conversao, 1);
    assert.equal(fiveResumo.total.tempoMedio, 30);
    assert.equal(fiveResumo.total.conversao, 0);
    assert.ok(Number.isFinite(fiveResumo.ultimoEventoEm));
    const semEventos = await resumoDe(five, { ...q, jogo: 'five-dawns', disp: 'tab' }, T(D2));
    assert.equal(semEventos.ultimoEventoEm, null);
    const historico = await resumoDe(five, { de: '2026-11-30', ate: '2026-11-30', jogo: 'five-dawns' }, T(D2));
    assert.equal(historico.ultimoEventoEm, fiveResumo.ultimoEventoEm);
    assert.deepEqual(fiveResumo.funilFiveDawns, { partida: 1, abate: 0, pistola: 1, atirou: 1, resgate: 1, dirigiu: 1, atropelou: 0, escola: 0, dano: 1, morte: 1 });
    assert.deepEqual(fiveResumo.primeirosTempos.historia.atirou, { mediana: 52, amostras: 1 });
    assert.deepEqual(fiveResumo.causas.historia, { dano: { outra: 1 }, morte: { hunger: 1 } });
    assert.deepEqual(fiveResumo.pistolaTiro.find(a => a.aparelho === 'pc'), { aparelho: 'pc', pegaram: 1, atiraram: 1, taxa: 1, mediana: 12 });
    assert.deepEqual(fiveResumo.pistolaTiro.find(a => a.aparelho === 'cel'), { aparelho: 'cel', pegaram: 0, atiraram: 0, taxa: null, mediana: null });
    assert.deepEqual(fiveResumo.primeirosTempos.historia.dirigiu, { mediana: 32, amostras: 1 });
    assert.deepEqual(fiveResumo.dirigiuTempo.find(a => a.aparelho === 'pc').dirigiu, { plays: 1, mediana: 30, media: 30, cincoMin: 0 });
    assert.equal(fiveResumo.dirigiuTempo.find(a => a.aparelho === 'pc').semDirigir.plays, 0);
    assert.deepEqual(fiveResumo.fpsTempo.find(a => a.aparelho === 'pc').f20, { plays: 1, mediana: 30, media: 30, cincoMin: 0 });
    assert.equal(fiveResumo.fpsTempo.find(a => a.aparelho === 'pc').f60.plays, 0);
    assert.deepEqual(fiveResumo.primeirosTempos.historia.resgate, { mediana: 65, amostras: 1 });
    assert.deepEqual(fiveResumo.primeirosTempos.sobrevivencia.dirigiu, { mediana: 4, amostras: 1 });
    assert.deepEqual(fiveResumo.aparelhos.find(a => a.aparelho === 'pc'), { aparelho: 'pc', jogadores: 1, convertidos: 0, plays: 1, conversao: 0, tempoMedio: 30 });
    assert.equal(fiveResumo.aparelhos.find(a => a.aparelho === 'tab').tempoMedio, null);

    // Mobile = celular + tablet, como na CrazyGames
    const cel = { ...ev(B, 'cg', 'pplayb01', 'carregou', { ms: 900 }), d: 'cel', jogo: 'five-dawns' };
    const tab = { ...ev(C, 'cg', 'pplayc01', 'carregou', { ms: 900 }), d: 'tab', jogo: 'five-dawns' };
    for (const [abre, s] of [[cel, 90], [tab, 40]]) {
      await gravarEvento(five, abre, T(D1));
      await gravarEvento(five, { ...abre, e: 'tempo', s }, T(D1));
      await gravarEvento(five, { ...abre, e: 'passo', n: 'partida' }, T(D1));
    }
    const leitor = firebase({ ...cfg, namespace: 'five-dawns' }); // conexão nova: a anterior guardou o dia em cache
    const comMobile = await resumoDe(leitor, { ...q, jogo: 'five-dawns' }, T(D2));
    const mob = comMobile.aparelhos.find(a => a.aparelho === 'mob');
    assert.deepEqual(mob, { aparelho: 'mob', jogadores: 2, convertidos: 1, plays: 2, conversao: 0.5, tempoMedio: 65 });
    const soMobile = await resumoDe(leitor, { ...q, jogo: 'five-dawns', disp: 'mob' }, T(D2));
    assert.equal(soMobile.total.jogadores, 2);
    assert.equal(soMobile.total.tempoMedio, 65);
  } finally {
    srv.fechar();
  }
});
