// O site do teste do Rio Dead Delivery manda aqui como cada partida foi (mesma chave de api/acesso.js). Ver lib/fichas.js.
import { bancoRio } from '../lib/banco.js';
import { guardar } from '../lib/fichas.js';
import { igual, limpar } from '../lib/senha.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false });
  const chave = limpar(process.env.ACESSO_CHAVE);
  if (!chave || !igual(req.headers['x-acesso-chave'], chave)) return res.status(401).json({ ok: false, erro: 'ACESSO_CHAVE diferente nos dois projetos.' });
  try {
    const d = typeof req.body === 'string' ? (req.body.length > 400000 ? {} : JSON.parse(req.body)) : req.body || {};
    return res.status(200).json(await guardar(bancoRio, d));
  } catch (err) {
    console.error('ficha', err);
    return res.status(500).json({ ok: false });
  }
}
