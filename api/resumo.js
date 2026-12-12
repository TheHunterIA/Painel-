// Números do painel (protegido pela senha da variável PAINEL_SENHA, enviada no cabeçalho x-senha).
// ?de=AAAA-MM-DD&ate=AAAA-MM-DD (UTC, até 92 dias), ?origem=cg|fora|qa|todos, ?disp=pc|cel|tab|todos, ?marco=1 (só plays desde o marcador)
import { banco, configurado } from '../lib/banco.js';
import { calcularResumo } from '../lib/resumo.js';

// Ignora espaços, quebras de linha e aspas em volta (comuns ao colar o valor no Vercel)
const limpar = (s) => String(s ?? '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const senha = limpar(process.env.PAINEL_SENHA);
  if (!senha) return res.status(500).json({ erro: 'Defina a variável PAINEL_SENHA no Vercel e publique de novo (Redeploy).' });
  let enviada = String(req.headers['x-senha'] || '');
  try { enviada = decodeURIComponent(enviada); } catch { /* senha antiga sem codificação */ }
  if (limpar(enviada) !== senha) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    const r = await calcularResumo(banco, req.query || {});
    return res.status(200).json({ configurado, ...r });
  } catch (err) {
    console.error('resumo', err);
    return res.status(500).json({ erro: 'Falha ao ler o banco: ' + (err && err.message) });
  }
}
