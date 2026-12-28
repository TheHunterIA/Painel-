// Códigos de acesso do teste do Rio: na memória e na imitação do Firebase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Redis } from '@upstash/redis';
import { memoria } from '../lib/banco.js';
import { firebase } from '../lib/firebase.js';
import { conferir, criar, limparCodigo, listar, mudar } from '../lib/acessos.js';
import { guardar, lerFicha, apagarFicha } from '../lib/fichas.js';
import { subirRtdbFalso } from './rtdb-falso.mjs';
import { subirShim } from './redis-shim.mjs';

const A = 'a'.repeat(48), B = 'b'.repeat(48);
async function roda(b) {
  const k = await criar(b, { nome: ' Ana ', dias: 7 }, 1000);
  assert.match(k, /^[A-Z]+-[2-9A-Z]{6}$/);
  assert.equal((await conferir(b, { codigo: 'NADA-123456', ficha: A, novo: true }, 2000)).motivo, 'invalido');
  assert.equal((await conferir(b, { codigo: '__proto__', ficha: A, novo: true }, 2000)).motivo, 'invalido');
  assert.equal((await conferir(b, { codigo: k, ficha: 'curta', novo: true }, 2000)).motivo, 'invalido');
  // sem digitar, ninguém ocupa a vaga
  assert.equal((await conferir(b, { codigo: k, ficha: A }, 2000)).motivo, 'usado');
  // dois ao mesmo tempo: só um entra
  const r = await Promise.all([A, B].map((ficha) => conferir(b, { codigo: ' ' + k.toLowerCase().replace('-', ' '), ficha, novo: true }, 3000)));
  assert.equal(r.filter((x) => x.ok).length, 1);
  const [dono, outro] = r[0].ok ? [A, B] : [B, A];
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 4000)).ok, true);
  assert.equal((await conferir(b, { codigo: k, ficha: outro, novo: true }, 4000)).motivo, 'usado');
  let [l] = await listar(b);
  assert.deepEqual([l.nome, l.usado, l.visto, l.vezes], ['Ana', 3000, 4000, 2]);
  const [antes] = await listar(b);
  await mudar(b, 'renomear', k, '  Nome novo  ');
  assert.deepEqual((await listar(b))[0], { ...antes, nome: 'Nome novo' }); // só o nome muda
  await assert.rejects(mudar(b, 'renomear', k, '  '));
  await assert.rejects(mudar(b, 'renomear', 'NADA-123456', 'x'));
  await mudar(b, 'cancelar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 5000)).motivo, 'cancelado');
  await mudar(b, 'reativar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 5000)).ok, true);
  // liberado: o antigo sai, e não volta sozinho; o novo entra
  await mudar(b, 'liberar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 6000)).motivo, 'usado');
  assert.equal((await conferir(b, { codigo: k, ficha: outro, novo: true }, 6000)).ok, true);
  assert.equal((await conferir(b, { codigo: k, ficha: outro }, 1000 + 8 * 864e5)).motivo, 'vencido');
  // a ficha: só o dono grava, cada envio substitui o anterior, e lixo não entra
  const S = { id: 'ab'.repeat(8), ini: 1, fim: 2, seg: 60, ap: { tipo: 'celular', modelo: 'Moto G', so: 'Android 14', nav: 'Chrome', lixo: 'x' }, fps: { m: 58 }, pos: { d: 3 }, n: { pri: 95, ch: 4, chOk: 'x', motos: { Urbana: 30, __proto__x: 1, '<b>': 2 }, lixo: 1 }, ev: [{ s: 1, k: 'morte', x: ['Você se espatifou.', 'Lapa', 1, 2, 0] }, null, { s: 2, k: 'relato', x: ['é <b>ruim</b>', { d: 3 }] }] };
  assert.equal((await guardar(b, { codigo: k, ficha: dono, sessao: S }, 6000)).ok, false);
  assert.equal((await guardar(b, { codigo: k, ficha: outro, sessao: { ...S, id: '../x' } }, 6000)).ok, false);
  for (const seg of [60, 120]) assert.equal((await guardar(b, { codigo: k, ficha: outro, sessao: { ...S, seg } }, 6000)).ok, true);
  await guardar(b, { codigo: k, ficha: outro, sessao: { ...S, seg: 5, fim: 1 } }, 6000); // atrasada
  await guardar(b, { codigo: k, ficha: outro, sessao: { ...S, id: 'cd'.repeat(8), ini: 5 } }, 6000);
  const L = await lerFicha(b, k);
  assert.deepEqual(L.map((x) => [x.ini, x.seg, x.ev.length]), [[5, 60, 2], [1, 120, 2]]);
  assert.equal(L[0].ap.lixo, undefined);
  assert.equal(L[0].ev[1].x[1].d, 3);
  assert.deepEqual(L[0].n, { motos: { Urbana: 30 }, pri: 95, ch: 4, chOk: 0, so: 0, soOk: 0, pil: 0, pe: 0 });
  [l] = await listar(b);
  assert.equal(l.aparelho, 'celular, Moto G, Android 14, Chrome');
  assert.equal(l.vezes, 4); // mandar a ficha não conta como abrir o jogo
  await mudar(b, 'apagar', k);
  await apagarFicha(b, k);
  assert.deepEqual(await lerFicha(b, k), []);
  assert.equal((await conferir(b, { codigo: k, ficha: outro }, 7000)).motivo, 'invalido');
  await assert.rejects(criar(b, { nome: ' ' }));
}
test('acessos na memória', () => roda(memoria()));
test('acessos no Firebase (imitação)', async () => {
  const f = await subirRtdbFalso();
  try { await roda(firebase({ url: f.url, token: 'owner', namespace: 'rio-teste' })); } finally { await f.fechar?.(); }
});
const temRedis = spawnSync('redis-server', ['--version']).status === 0;
test('acessos num Redis de verdade', { skip: !temRedis && 'redis-server não instalado' }, async () => {
  const porta = 17500 + Math.floor(Math.random() * 1000);
  const srv = spawn('redis-server', ['--port', String(porta), '--save', '', '--appendonly', 'no'], { stdio: 'ignore' });
  try {
    await new Promise((ok) => setTimeout(ok, 400));
    const shim = await subirShim(porta);
    try { await roda(new Redis({ url: shim.url, token: 'teste', enableTelemetry: false })); } finally { shim.fechar(); }
  } finally { srv.kill(); }
});
test('código aceita minúscula, espaço e acento', () => assert.equal(limparCodigo(' sabiá 7k2mqx '), 'SABIA-7K2MQX'));

// as contas da ficha moram na página: o teste tira de lá as funções que não mexem na tela
test('contas da ficha: o dia mais longe e o último final', async () => {
  const { readFile } = await import('node:fs/promises');
  const h = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const js = h.slice(h.indexOf('const tempo = '), h.indexOf('// todos juntos'));
  const { contas, jogo } = new Function(js + ';return { contas, jogo };')();
  const base = { seg: 100, fps: { m: 60 }, ap: {}, pos: { d: 1 } };
  // da mais nova pra mais antiga, como o servidor manda
  const S = [
    { ...base, ini: 3e6, ev: [{ s: 1, k: 'joga', d: 1, x: ['história', 1, 60] }], n: { pri: 0, ch: 2, chOk: 1, so: 0, soOk: 0, pil: 50, pe: 50, motos: { Urbana: 50 } } },
    { ...base, ini: 2e6, ev: [{ s: 5, k: 'dia', d: 32, x: 32 }, { s: 9, k: 'final', d: 32, x: 'imunidade' }], n: { pri: 40, ch: 1, chOk: 1, so: 0, soOk: 0, pil: 100, pe: 0, motos: { Urbana: 100 } } },
    { ...base, ini: 1e6, pos: { d: 20 }, ev: [{ s: 9, k: 'final', d: 20, x: 'comum' }], n: { pri: 0, ch: 0, chOk: 0, so: 0, soOk: 0, pil: 0, pe: 100, motos: {} } },
  ];
  const n = Object.fromEntries(contas(S).nums);
  assert.equal(n['Dia mais longe'], 32);
  assert.equal(n.Final, 'imunidade');
  const j = jogo(S);
  assert.deepEqual([j.pri, j.ch, j.chOk, j.pil, j.pe, j.motos.Urbana], [140, 3, 2, 150, 150, 150]); // 100 s sem entregar, e mais 40
});
