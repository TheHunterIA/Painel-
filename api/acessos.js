// Criar, cancelar e liberar os códigos do teste do Rio Dead Delivery (página inicial).
// Protegido pela mesma senha do painel, no cabeçalho x-senha.
import { bancoRio, configurado } from '../lib/banco.js';
import { criar, listar, mudar } from '../lib/acessos.js';
import { apagarFicha, lerFicha } from '../lib/fichas.js';
import { igual, limpar } from '../lib/senha.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const senha = limpar(process.env.PAINEL_SENHA);
  if (!senha) return res.status(500).json({ erro: 'Defina a variável PAINEL_SENHA no Vercel e publique de novo (Redeploy).' });
  let enviada = String(req.headers['x-senha'] || '');
  try { enviada = decodeURIComponent(enviada); } catch { /* sem codificação */ }
  if (!igual(enviada, senha)) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    let novo = null;
    if (req.method === 'POST') {
      const d = typeof req.body === 'string' ? JSON.parse(req.body.slice(0, 2000)) : req.body || {};
      try {
        if (d.acao === 'criar') novo = await criar(bancoRio, d);
        else {
          await mudar(bancoRio, d.acao, String(d.codigo), d.nome);
          if (d.acao === 'apagar') await apagarFicha(bancoRio, String(d.codigo));
        }
      } catch (e) { return res.status(400).json({ erro: e.message }); }
    } else if (req.method !== 'GET') return res.status(405).json({ erro: 'Método inválido.' });
    if (req.query?.ficha) return res.status(200).json({ sessoes: await lerFicha(bancoRio, String(req.query.ficha).slice(0, 40)) });
    return res.status(200).json({ configurado, chave: !!limpar(process.env.ACESSO_CHAVE), novo, codigos: await listar(bancoRio) });
  } catch (err) {
    console.error('acessos', err);
    return res.status(500).json({ erro: 'Falha no banco: ' + (err && err.message) });
  }
}
