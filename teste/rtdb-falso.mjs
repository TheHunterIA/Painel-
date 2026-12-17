// Só para testes: imita a API REST do Firebase Realtime Database (GET, PUT com if-match/ETag,
// PATCH com vários caminhos e o valor de servidor "increment"). Quando há o emulador do Firebase
// (FIREBASE_EMU_URL), o mesmo teste roda nele, para conferir que esta imitação se comporta igual.
import http from 'node:http';
import { createHash } from 'node:crypto';

export async function subirRtdbFalso() {
  let raiz = null;
  const partes = (p) => decodeURIComponent(p).replace(/\.json$/, '').split('/').filter(Boolean);
  const ler = (ps) => ps.reduce((o, k) => (o && typeof o === 'object' ? o[k] ?? null : null), raiz);
  const limpar = (o) => {
    if (!o || typeof o !== 'object') return o;
    for (const k of Object.keys(o)) { o[k] = limpar(o[k]); if (o[k] === null) delete o[k]; }
    return Object.keys(o).length ? o : null;
  };
  const gravar = (ps, v) => {
    if (!ps.length) { raiz = v; return; }
    if (!raiz || typeof raiz !== 'object') raiz = {};
    let o = raiz;
    for (const k of ps.slice(0, -1)) { if (!o[k] || typeof o[k] !== 'object') o[k] = {}; o = o[k]; }
    const ult = ps[ps.length - 1];
    if (v && typeof v === 'object' && '.sv' in v) {
      v = v['.sv'] === 'timestamp' ? Date.now() : (typeof o[ult] === 'number' ? o[ult] : 0) + v['.sv'].increment;
    }
    o[ult] = v;
    raiz = limpar(raiz);
  };
  const etag = (v) => (v == null ? 'null_etag' : createHash('sha1').update(JSON.stringify(v)).digest('base64'));
  const srv = http.createServer(async (req, res) => {
    let corpo = '';
    for await (const p of req) corpo += p;
    const u = new URL(req.url, 'http://x');
    const ps = partes(u.pathname);
    const enviar = (st, v) => { res.statusCode = st; res.setHeader('ETag', etag(ler(ps))); res.end(JSON.stringify(v)); };
    if (req.method === 'GET') return enviar(200, ler(ps));
    const v = corpo ? JSON.parse(corpo) : null;
    if (req.method === 'PUT') {
      const im = req.headers['if-match'];
      if (im && im !== etag(ler(ps))) return enviar(412, ler(ps));
      gravar(ps, v);
      return enviar(200, v);
    }
    if (req.method === 'PATCH') {
      for (const [k, x] of Object.entries(v)) gravar([...ps, ...partes(k)], x);
      return enviar(200, v);
    }
    res.statusCode = 405; res.end();
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${srv.address().port}`, fechar: () => srv.close(), dados: () => raiz };
}
