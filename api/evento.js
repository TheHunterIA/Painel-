// Recebe um evento do jogo (navigator.sendBeacon, corpo JSON em texto). Ver lib/eventos.js.
// O endereço é público (qualquer um pode enviar), então tudo é validado e limitado.
import { bancoDoJogo } from '../lib/jogos.js';
import { gravarEvento } from '../lib/eventos.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).end();

  let d = req.body;
  try {
    if (Buffer.isBuffer(d)) d = d.toString('utf8');
    if (typeof d === 'string') {
      if (d.length > 2000) return res.status(413).end();
      d = JSON.parse(d);
    }
  } catch {
    return res.status(400).end();
  }
  try {
    const banco = bancoDoJogo(d?.jogo);
    if (!banco) return res.status(400).end();
    const ok = await gravarEvento(banco, d);
    return res.status(ok ? 204 : 400).end();
  } catch (err) {
    console.error('banco', err);
    return res.status(500).end();
  }
}
