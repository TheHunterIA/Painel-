import { banco, bancoFiveDawns } from './banco.js';

export const JOGOS = ['red-leader', 'five-dawns'];

export function bancoDoJogo(jogo = 'red-leader') {
  if (!JOGOS.includes(jogo)) return null;
  return jogo === 'five-dawns' ? bancoFiveDawns : banco;
}
