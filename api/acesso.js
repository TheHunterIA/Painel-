// O site do teste do Rio Dead Delivery pergunta aqui se um código vale (de servidor pra servidor,
// com a chave da variável ACESSO_CHAVE, que tem o mesmo valor nos dois projetos). Ver lib/acessos.js.
import { bancoRio } from '../lib/banco.js';
import { conferir } from '../lib/acessos.js';
import { igual, limpar } from '../lib/senha.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, motivo: 'erro' });
  const chave = limpar(process.env.ACESSO_CHAVE);
  if (!chave) return res.status(500).json({ ok: false, motivo: 'erro', erro: 'Defina ACESSO_CHAVE no projeto do painel.' });
  if (!igual(req.headers['x-acesso-chave'], chave)) return res.status(401).json({ ok: false, motivo: 'erro', erro: 'ACESSO_CHAVE diferente nos dois projetos.' });
  try {
    const d = typeof req.body === 'string' ? JSON.parse(req.body.slice(0, 2000)) : req.body || {};
    return res.status(200).json(await conferir(bancoRio, { codigo: d.codigo, ficha: d.ficha, novo: d.novo === true }));
  } catch (err) {
    console.error('acesso', err);
    return res.status(500).json({ ok: false, motivo: 'erro' });
  }
}
