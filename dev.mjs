// Servidor local para testar o painel sem o Vercel: node dev.mjs  (porta 3030, ou PORT=...)
// Usa o banco em memória se as variáveis do Upstash não estiverem definidas. Senha: PAINEL_SENHA ou "teste".
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import evento from './api/evento.js';
import resumo from './api/resumo.js';
import acesso from './api/acesso.js';
import ficha from './api/ficha.js';
import acessos from './api/acessos.js';

process.env.PAINEL_SENHA ||= 'teste';
process.env.ACESSO_CHAVE ||= 'chave-de-teste-so-no-computador';
const rotas = { '/api/evento': evento, '/api/resumo': resumo, '/api/acesso': acesso, '/api/acessos': acessos, '/api/ficha': ficha }
const paginas = { '/': 'index.html', '/index.html': 'index.html', '/acessos.html': 'acessos.html', '/jogos.html': 'jogos.html' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const rota = rotas[url.pathname];
  if (!rota) {
    if (!paginas[url.pathname]) { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'text/html; charset=utf-8');
    return res.end(await readFile(new URL('./public/' + paginas[url.pathname], import.meta.url)));
  }
  let corpo = '';
  for await (const p of req) corpo += p;
  req.body = corpo;
  req.query = Object.fromEntries(url.searchParams);
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (o) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
  await rota(req, res);
}).listen(Number(process.env.PORT) || 3030, () => console.log('painel em http://localhost:' + (Number(process.env.PORT) || 3030)));
