// Números do painel (protegido pela senha da variável PAINEL_SENHA, enviada no cabeçalho x-senha).
// ?de=AAAA-MM-DD&ate=AAAA-MM-DD (UTC, até 92 dias), ?origem=cg|fora|qa|todos, ?disp=pc|cel|tab|todos
import { banco, configurado } from '../lib/banco.js';
import { calcularResumo } from '../lib/resumo.js';

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const senha = process.env.PAINEL_SENHA;
  if (!senha) return res.status(500).json({ erro: 'Defina a variável PAINEL_SENHA no Vercel.' });
  if (req.headers['x-senha'] !== senha) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    const r = await calcularResumo(banco, req.query || {});
    return res.status(200).json({ configurado, ...r });
  } catch (err) {
    console.error('resumo', err);
    return res.status(500).json({ erro: 'Falha ao ler o banco: ' + (err && err.message) });
  }
}
