// Códigos de acesso do teste do Rio Dead Delivery.
// Um código libera um navegador só. Quem usa primeiro fica com ele; "liberar" abre a vaga de novo.
//
//   codigos             a lista (JSON): { CODIGO: { nome, criado, ate, cancelado, vaga } }
//   uso:<codigo>:<vaga> quem ocupou a vaga: "u" + resumo da ficha do navegador + "." + hora
//   visto:<codigo>      última vez que abriu: "t" + hora + "." + quantas vezes
//
// A ficha em si nunca é gravada, só o resumo dela. As letras na frente evitam que o Upstash
// leia o texto como número.
import { createHash, randomInt } from 'node:crypto';

const PALAVRAS = 'CAPIVARA TUCANO MATE BONDE LARANJEIRA CHINELO PIPA GOIABA CAJU JACA BISCOITO KOMBI PANDEIRO CORETO SABIA MARITACA QUINDIM PAMONHA FAROFA JANGADA'.split(' ');
// sem 0/O, 1/I/L: ninguém erra ao copiar da tela
const LETRAS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const MAXIMO = 300;

const resumo = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 40);
/** Aceita minúsculas, espaços e traços trocados. */
export const limparCodigo = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

async function ler(banco) {
  const v = await banco.get('codigos');
  if (!v) return {};
  return typeof v === 'string' ? JSON.parse(v) : v; // o Upstash já devolve o objeto pronto
}
const gravar = (banco, c) => banco.set('codigos', JSON.stringify(c));
const novoCodigo = () => PALAVRAS[randomInt(PALAVRAS.length)] + '-' + Array.from({ length: 6 }, () => LETRAS[randomInt(LETRAS.length)]).join('');

const limparNome = (s) => {
  const nome = String(s ?? '').trim().slice(0, 60);
  if (!nome) throw new Error('Diga de quem é o código.');
  return nome;
};

export async function criar(banco, { nome, dias } = {}, agora = Date.now()) {
  nome = limparNome(nome);
  const c = await ler(banco);
  if (Object.keys(c).length >= MAXIMO) throw new Error('Limite de códigos atingido. Apague os antigos.');
  let k;
  do k = novoCodigo(); while (c[k]);
  const n = Math.floor(Number(dias));
  c[k] = { nome, criado: agora, ate: n > 0 ? agora + Math.min(n, 365) * 864e5 : null, cancelado: false, vaga: 1 };
  await gravar(banco, c);
  return k;
}

export async function mudar(banco, acao, codigo, nome) {
  const c = await ler(banco), q = c[codigo];
  if (!Object.hasOwn(c, codigo)) throw new Error('Esse código não existe.');
  if (acao === 'cancelar') q.cancelado = true;
  else if (acao === 'reativar') q.cancelado = false;
  else if (acao === 'liberar') q.vaga++; // o navegador antigo perde o acesso, e o próximo que digitar entra
  else if (acao === 'renomear') q.nome = limparNome(nome); // o código, o acesso e a ficha continuam iguais
  else if (acao === 'apagar') delete c[codigo];
  else throw new Error('Ação desconhecida.');
  await gravar(banco, c);
}

export async function listar(banco) {
  const c = await ler(banco);
  return (await Promise.all(Object.entries(c).map(async ([codigo, q]) => {
    const [uso, visto, aparelho] = await Promise.all([banco.get(`uso:${codigo}:${q.vaga}`), banco.get('visto:' + codigo), banco.get('aparelho:' + codigo)]);
    const [t, vezes] = visto ? String(visto).slice(1).split('.') : [];
    return { codigo, nome: q.nome, criado: q.criado, ate: q.ate, cancelado: q.cancelado, usado: uso ? Number(String(uso).split('.')[1]) : null, visto: t ? Number(t) : null, vezes: Number(vezes) || 0, aparelho: aparelho || '' };
  }))).sort((a, b) => b.criado - a.criado);
}

/**
 * Confere um código. novo: a pessoa acabou de digitar, então pode ocupar a vaga;
 * sem isso (o navegador voltou), só vale se a vaga já for dele. visita: conta como uma abertura do jogo.
 * @returns {{ok: true, codigo: string} | {ok: false, motivo: 'invalido'|'usado'|'cancelado'|'vencido'}}
 */
export async function conferir(banco, { codigo, ficha, novo, visita = true }, agora = Date.now()) {
  codigo = limparCodigo(codigo);
  const nao = (motivo) => ({ ok: false, motivo });
  if (!codigo || typeof ficha !== 'string' || ficha.length < 32 || ficha.length > 200) return nao('invalido');
  const c = await ler(banco);
  if (!Object.hasOwn(c, codigo)) return nao('invalido');
  const q = c[codigo];
  if (q.cancelado) return nao('cancelado');
  if (q.ate && agora > q.ate) return nao('vencido');
  const chave = `uso:${codigo}:${q.vaga}`, meu = 'u' + resumo(ficha);
  let dono = await banco.get(chave);
  // nx: se dois navegadores chegarem juntos, só o primeiro fica com a vaga
  if (!dono && novo) dono = (await banco.set(chave, meu + '.' + agora, { nx: true, get: true })) || meu;
  if (!dono || String(dono).split('.')[0] !== meu) return nao('usado');
  if (!visita) return { ok: true, codigo };
  const vezes = Number(String((await banco.get('visto:' + codigo)) || '').split('.')[1]) || 0;
  await banco.set('visto:' + codigo, `t${agora}.${vezes + 1}`);
  return { ok: true, codigo };
}
