import { createHash, timingSafeEqual } from 'node:crypto';

// Ignora espaços, quebras de linha e aspas em volta (comuns ao colar o valor no Vercel)
export const limpar = (s) => String(s ?? '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();
const h = (s) => createHash('sha256').update(s).digest();
/** Compara sem revelar, pelo tempo de resposta, quantas letras estavam certas. */
export const igual = (a, b) => timingSafeEqual(h(limpar(a)), h(limpar(b)));
