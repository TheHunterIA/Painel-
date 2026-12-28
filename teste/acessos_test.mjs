// Códigos de acesso do teste do Rio: na memória e na imitação do Firebase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { Redis } from '@upstash/redis';
import { memoria } from '../lib/banco.js';
import { firebase } from '../lib/firebase.js';
import { conferir, criar, limparCodigo, listar, mudar } from '../lib/acessos.js';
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
  await mudar(b, 'cancelar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 5000)).motivo, 'cancelado');
  await mudar(b, 'reativar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 5000)).ok, true);
  // liberado: o antigo sai, e não volta sozinho; o novo entra
  await mudar(b, 'liberar', k);
  assert.equal((await conferir(b, { codigo: k, ficha: dono }, 6000)).motivo, 'usado');
  assert.equal((await conferir(b, { codigo: k, ficha: outro, novo: true }, 6000)).ok, true);
  assert.equal((await conferir(b, { codigo: k, ficha: outro }, 1000 + 8 * 864e5)).motivo, 'vencido');
  await mudar(b, 'apagar', k);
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
