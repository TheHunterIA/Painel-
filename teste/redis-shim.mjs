// Só para testes: imita a API REST do Upstash sobre um Redis local (redis-server), para rodar o
// cliente @upstash/redis de verdade contra comandos reais do Redis.
import http from 'node:http';
import net from 'node:net';

function cliente(porta) {
  const sock = net.connect(porta, '127.0.0.1');
  let buf = Buffer.alloc(0);
  const fila = [];
  const ler = () => {
    while (fila.length) {
      const r = parse(buf, 0);
      if (!r) return;
      buf = buf.subarray(r.fim);
      fila.shift()(r.v);
    }
  };
  sock.on('data', (d) => { buf = Buffer.concat([buf, d]); ler(); });
  const enc = (args) => '*' + args.length + '\r\n' + args.map((a) => { const s = Buffer.from(String(a)); return '$' + s.length + '\r\n' + s + '\r\n'; }).join('');
  return {
    cmd: (args) => new Promise((ok) => { fila.push(ok); sock.write(enc(args)); }),
    fechar: () => sock.end(),
  };
}

function parse(b, i) {
  const nl = b.indexOf('\r\n', i);
  if (nl < 0) return null;
  const t = String.fromCharCode(b[i]), linha = b.toString('utf8', i + 1, nl);
  if (t === '+') return { v: linha, fim: nl + 2 };
  if (t === '-') return { v: { erro: linha }, fim: nl + 2 };
  if (t === ':') return { v: Number(linha), fim: nl + 2 };
  if (t === '$') {
    const n = Number(linha);
    if (n < 0) return { v: null, fim: nl + 2 };
    if (b.length < nl + 2 + n + 2) return null;
    return { v: b.toString('utf8', nl + 2, nl + 2 + n), fim: nl + 2 + n + 2 };
  }
  if (t === '*') {
    const n = Number(linha);
    if (n < 0) return { v: null, fim: nl + 2 };
    const o = [];
    let j = nl + 2;
    for (let k = 0; k < n; k++) { const r = parse(b, j); if (!r) return null; o.push(r.v); j = r.fim; }
    return { v: o, fim: j };
  }
  throw new Error('RESP desconhecido: ' + t);
}

/** Sobe o shim HTTP; devolve { url, fechar }. */
export async function subirShim(portaRedis) {
  const c = cliente(portaRedis);
  const resp = (v) => (v && v.erro ? { error: v.erro } : { result: v });
  const srv = http.createServer((req, res) => {
    let corpo = '';
    req.on('data', (d) => { corpo += d; });
    req.on('end', async () => {
      const dados = JSON.parse(corpo || 'null');
      let out;
      if (req.url.startsWith('/pipeline') || req.url.startsWith('/multi-exec')) {
        out = [];
        for (const args of dados) out.push(resp(await c.cmd(args)));
      } else out = resp(await c.cmd(dados));
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + srv.address().port, fechar: () => { srv.close(); c.fechar(); }, redis: c };
}
