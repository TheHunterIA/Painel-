// Números do painel (protegido pela senha da variável PAINEL_SENHA, enviada no cabeçalho x-senha
// ou em Authorization: Bearer <senha>, para ferramentas que só sabem mandar esse formato).
// ?de=AAAA-MM-DD&ate=AAAA-MM-DD (UTC, até 92 dias), ?origem=cg|fora|qa|todos, ?disp=pc|mob|cel|tab|todos (mob = celular + tablet), ?marco=1 (só plays desde o marcador)
import { configurado, nomeBanco } from '../lib/banco.js';
import { bancoDoJogo } from '../lib/jogos.js';
import { resumoDe } from '../lib/resumo.js';

// Ignora espaços, quebras de linha e aspas em volta (comuns ao colar o valor no Vercel)
const limpar = (s) => String(s ?? '').trim().replace(/^(['"])(.*)\1$/s, '$2').trim();

// Mesma consulta em menos de 60 s (vários cliques em Atualizar, a seção Basic Launch): reaproveita a
// resposta enquanto a função continua quente, em vez de gastar centenas de comandos no banco de novo.
const CACHE_MS = 60 * 1000;
const cache = new Map();

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const senha = limpar(process.env.PAINEL_SENHA);
  if (!senha) return res.status(500).json({ erro: 'Defina a variável PAINEL_SENHA no Vercel e publique de novo (Redeploy).' });
  const bearer = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ''));
  let enviada = String(req.headers['x-senha'] || (bearer ? bearer[1] : ''));
  try { enviada = decodeURIComponent(enviada); } catch { /* senha antiga sem codificação */ }
  if (limpar(enviada) !== senha) return res.status(401).json({ erro: 'Senha incorreta.' });
  try {
    const q = req.query || {};
    const banco = bancoDoJogo(q.jogo);
    if (!banco) return res.status(400).json({ erro: 'Jogo inválido.' });
    const chave = JSON.stringify([q.jogo, q.de, q.ate, q.origem, q.disp, q.marco]);
    const c = cache.get(chave);
    if (c && Date.now() - c.t < CACHE_MS) return res.status(200).json(c.r);
    const dados = await resumoDe(banco, q);
    const r = { configurado, banco: nomeBanco, atualizadoEm: Date.now(), ...dados };
    if (cache.size > 50) cache.clear();
    cache.set(chave, { t: Date.now(), r });
    return res.status(200).json(r);
  } catch (err) {
    console.error('resumo', err);
    return res.status(500).json({ erro: 'Falha ao ler o banco: ' + (err && err.message) });
  }
}
