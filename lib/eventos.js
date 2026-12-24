// Grava um evento do jogo. Separado do handler HTTP para os testes chamarem direto.
//
// Chaves (seg = origem.aparelho, ex.: "cg.pc"; dia = AAAA-MM-DD em UTC):
//   pd:<play>                 dia|seg|jogador da play (definidos pelo 1º evento que chega)
//   pf:<jogador>              1º dia do jogador ("antes" = já jogava antes da telemetria)
//   segs                      segmentos que já receberam dados
//   msegs / marco:ini:<MARCO> segmentos do marcador (MARCO + seg, mesmas chaves) / início dele (ms)
//   <seg>:plays:<dia>         plays que começaram a carregar          (conjunto)
//   <seg>:pl:<dia>            jogadores que abriram o jogo             (conjunto)
//   <seg>:novo:<dia>          jogadores novos (1º dia = este)          (conjunto)
//   <seg>:jog:<dia>           jogadores cuja play terminou de carregar (conjunto)
//   <seg>:carga:<dia>         play -> tempo de carregamento em ms       (zset, NX)
//   <seg>:pt:<dia>            play -> segundos de play                  (zset, só aumenta: GT)
//   <seg>:f<X>:<dia>          jogadores com uma play de X+ segundos     (conjunto)
//   <seg>:crc:<dia> / crj     plays recarregadas na carga / no jogo     (conjunto)
//   <seg>:crcu:<dia> / crju   jogadores afetados                        (conjunto)
//   <seg>:mi:<dia>            contadores de missão "modo|tipo|dif|campo" (hash)
//   <seg>:mj:<dia>:<modo|tipo> / mok:...  jogadores que começaram / venceram (conjunto)
//   <seg>:ps:<dia>:<passo>    jogadores que chegaram a um passo do começo (conjunto)
//   <seg>:fps:<dia>:<faixa>   jogadores por faixa de FPS em voo (f20/f40/f60) (conjunto)
//   <seg>:fpsp:<dia>          Five Dawns: play -> faixa de FPS (20/40/60) dos primeiros 5 s jogando (zset, NX)
//   <seg>:q:<dia>             nível gráfico -> jogadores (hash) · <seg>:sw:<dia> sem GPU (conjunto)
//   <seg>:qo:<dia>            "nível|origem|faixa FPS" e "lm|faixa do teste do Leve|faixa FPS" -> plays (hash)
//   <seg>:errc:<dia>          mensagem de erro -> vezes                 (hash)
//   <seg>:erros               últimos 200 erros                         (lista)
export const MARCOS = [60, 300, 600, 1800, 3600];
export const ORIGENS = ['cg', 'qa', 'fora'];
export const APARELHOS = ['pc', 'cel', 'tab'];
// Grupos do filtro e da comparação: 'mob' junta celular e tablet, como o "Mobile and Tablet" da CrazyGames
export const GRUPOS_APARELHO = { pc: ['pc'], mob: ['cel', 'tab'], cel: ['cel'], tab: ['tab'] };
export const aparelhoDoSeg = (seg) => String(seg).slice(String(seg).lastIndexOf('.') + 1);
const RESULTADOS = ['ok', 'falha', 'morte', 'abandono'];
const MODOS = ['prologo', 'missao', 'patrulha'];
const DIFS = ['STANDARD', 'VETERAN', 'ACE', '-'];
const ID = /^[a-z][a-z0-9]{7,23}$/;
const TIPO = /^[A-Z][A-Z_]{2,23}$/;
const TTL_PLAY = 3 * 86400;
/** Passos do começo do jogo, na ordem (telas e etapas do prólogo). */
export const PASSOS = ['menu', 'decolagem', 'emvoo', 'voo', 'virar', 'achar', 'acelerar', 'atirar', 'perto', 'acertou'];
export const MODOS_FIVE_DAWNS = ['historia', 'sobrevivencia'];
export const ULTIMO_EVENTO_FIVE_DAWNS = 'ultimo-evento';
/** Ações dentro da partida: chegam com modo e ms (tempo jogado no modo até a 1ª vez de cada uma). */
export const ACOES_FIVE_DAWNS = ['abate', 'pistola', 'atirou', 'resgate', 'dirigiu', 'atropelou', 'escola', 'dano', 'morte'];
export const PASSOS_FIVE_DAWNS = ['partida', ...ACOES_FIVE_DAWNS];
/** Causa do 1º dano e da 1ª morte (P.cause no jogo). */
export const CAUSAS_FIVE_DAWNS = ['zombie', 'brute', 'fire', 'blast', 'fall', 'bus', 'hunger'];
export const COM_CAUSA = ['dano', 'morte'];
export const FAIXAS_FPS = ['f20', 'f40', 'f60'];
export const NIVEIS = ['ULTRA_LOW', 'LOW', 'MEDIUM', 'HIGH'];
/** Por que o jogo escolheu o nível: guardado, sem GPU, teste do carregamento, queda em voo, jogador. */
export const ORIGENS_NIVEL = ['salvo', 'soft', 'carga', 'voo', 'manual'];
/** Faixas do custo do quadro de teste no Leve (ms); acima de 16 o jogo escolhe o Ultra leve. */
export const faixaTesteLeve = (ms) => (ms < 8 ? 'a8' : ms < 12 ? 'a12' : ms < 16 ? 'a16' : ms < 20 ? 'a20' : ms < 30 ? 'a30' : 'm30');

/** Marcador: prefixo dos segmentos que só têm plays criadas depois que ele entrou no ar.
 * Só vale para plays criadas no dia MARCO_DIA (UTC): no dia seguinte o painel normal já está limpo
 * e a gravação em dobro para sozinha. Para usar de novo, troque MARCO (m2~...) e MARCO_DIA e publique. */
export const MARCO = 'm1~';
export const MARCO_DIA = '2026-12-12';
/** Quando o marcador começou a contar (ms, 1ª play gravada com ele). */
export const MARCO_INI = 'marco:ini:' + MARCO;
/** Conjunto que lista os segmentos: os do marcador ficam fora de 'segs' para não somar em dobro. */
export const chaveSegs = (seg) => (seg.startsWith(MARCO) ? 'msegs' : 'segs');

/**
 * Modo econômico (padrão): grava só o necessário para Playtime, conversão, funil de tempo, carga e
 * crashes. Missões, passos do começo, FPS e erros são aceitos e ignorados (nenhum comando no banco).
 * O plano gratuito do Upstash tem 500 mil comandos/mês; o modo completo gastava ~60 mil/dia.
 * Para voltar ao completo (plano pago): variável PAINEL_COMPLETO=1 no Vercel. Com o Firebase é sempre completo.
 */
export const economico = () => (typeof process === 'undefined' ? true
  // Firebase Realtime Database: o plano gratuito não conta operações, então grava tudo
  : process.env.PAINEL_COMPLETO !== '1' && !process.env.FIREBASE_DB_URL);
const SO_COMPLETO = ['missao', 'passo', 'perf', 'erro'];

export const diaUTC = (t) => new Date(t).toISOString().slice(0, 10);

const inteiro = (v, min, max) => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const r = Math.round(v);
  return r >= min && r <= max ? r : null;
};

/** Valida o corpo. Devolve null se for inválido. */
export function validar(d) {
  if (!d || typeof d !== 'object' || d.v !== 1) return null;
  const e = typeof d.e === 'string' ? d.e : '';
  if (!['abriu', 'carregou', 'tempo', 'crash', 'missao', 'erro', 'passo', 'perf'].includes(e)) return null;
  if (!ID.test(d.p || '') || !ID.test(d.u || '')) return null;
  if (!ORIGENS.includes(d.o) || !APARELHOS.includes(d.d)) return null;
  // campos de cada evento: validados antes de gravar qualquer coisa
  if (e === 'carregou' && inteiro(d.ms, 0, 600000) === null) return null;
  if (e === 'tempo' && inteiro(d.s, 0, 24 * 3600) === null) return null;
  if (e === 'crash' && (!ID.test(d.pp || '') || !['carga', 'jogo'].includes(d.f))) return null;
  if (e === 'passo' && !(d.jogo === 'five-dawns' ? PASSOS_FIVE_DAWNS : PASSOS).includes(d.n)) return null;
  if (e === 'passo' && d.jogo === 'five-dawns' && (d.modo !== undefined || d.ms !== undefined)) {
    if (!ACOES_FIVE_DAWNS.includes(d.n) || !MODOS_FIVE_DAWNS.includes(d.modo) || inteiro(d.ms, 0, 86400000) === null) return null;
  }
  // causa desconhecida (versão nova do jogo) vira 'outra' em vez de perder o evento
  if (e === 'passo' && d.jogo === 'five-dawns' && d.causa !== undefined && !COM_CAUSA.includes(d.n)) return null;
  if (e === 'perf' && (!FAIXAS_FPS.includes(d.fb) || !NIVEIS.includes(d.q))) return null;
  if (e === 'missao') {
    if (!MODOS.includes(d.m) || !TIPO.test(d.t || '') || !DIFS.includes(d.df)) return null;
    if (d.k !== 'ini' && !(d.k === 'fim' && RESULTADOS.includes(d.r))) return null;
  }
  return { ...d, e, a: d.a === true };
}

/**
 * Grava o evento. `agora` = Date.now() do servidor (o relógio do jogador não é usado para o dia).
 * Devolve true se gravou.
 */
export async function gravarEvento(banco, d, agora = Date.now()) {
  const ev = validar(d);
  if (!ev) return false;
  if (economico() && SO_COMPLETO.includes(ev.e) && !(ev.jogo === 'five-dawns' && (ev.e === 'passo' || ev.e === 'perf'))) return true;
  const hoje = diaUTC(agora);
  let seg = ev.o + '.' + ev.d, dia = hoje, u = ev.u;

  // crash: o evento fala da play ANTERIOR (a que foi recarregada)
  const play = ev.e === 'crash' ? (ID.test(ev.pp || '') ? ev.pp : null) : ev.p;
  if (!play) return false;

  // 1º evento de uma play define o dia, o segmento e o jogador dela; os outros reaproveitam.
  // Plays criadas por esta versão levam a marca do MARCADOR (4º campo): os dados delas são gravados
  // também em segmentos à parte (MARCO + seg), que começam zerados quando o marcador entra no ar.
  let noMarco = false;
  const marcar = ev.jogo !== 'five-dawns' && !economico() && hoje === MARCO_DIA;
  // SET NX GET (1 comando em vez de 2): devolve o valor antigo, ou null se a play é nova
  const v = await banco.set('pd:' + play, `${hoje}|${seg}|${u}${marcar ? '|' + MARCO : ''}`, { nx: true, ex: TTL_PLAY, get: true });
  const criou = v == null || v === 'OK';
  if (!criou) {
    {
      let m;
      [dia, seg, u, m] = String(v).split('|');
      noMarco = m === MARCO;
    }
  } else {
    noMarco = marcar;
    const alvos = marcar ? [seg, MARCO + seg] : [seg];
    const p = banco.pipeline();
    if (marcar) p.set(MARCO_INI, agora, { nx: true });
    for (const s of alvos) {
      p.sadd(chaveSegs(s), s);
      p.sadd(`${s}:plays:${dia}`, play);
      p.sadd(`${s}:pl:${dia}`, u);
    }
    await p.exec();
    // jogador novo: 1º dia em que aparece (quem já jogava antes da telemetria fica como "antes")
    const primeiro = await banco.set('pf:' + u, ev.a ? 'antes' : dia, { nx: true });
    if (primeiro === 'OK' && !ev.a) for (const s of alvos) await banco.sadd(`${s}:novo:${dia}`, u);
  }

  const pl = banco.pipeline();
  let n = 0;
  let ok = true;
  for (const s of noMarco ? [seg, MARCO + seg] : [seg]) ok = escrever(pl, s, dia, play, u, ev, agora, () => n++) && ok;
  if (!ok) return false;
  if (ev.jogo === 'five-dawns') {
    pl.zadd(ULTIMO_EVENTO_FIVE_DAWNS, { gt: true }, { score: agora, member: seg });
    n++;
  }
  // Sem comandos a gravar, o Upstash não aceita o pipeline.
  if (n > 0) await pl.exec();
  return true;
}

/** Grava o evento nas chaves de um segmento. Devolve false se o evento for inválido. */
function escrever(pl, seg, dia, play, u, ev, agora, contar) {
  // conta os comandos: o Upstash recusa um pipeline vazio
  const p = new Proxy({}, { get: (_, nome) => (...a) => { contar(); pl[nome](...a); return p; } });
  const k = (nome) => `${seg}:${nome}:${dia}`;
  if (ev.e === 'carregou') {
    const ms = inteiro(ev.ms, 0, 600000);
    if (ms === null) return false;
    // segs/plays/pl já foram gravados quando a play foi criada (1º evento)
    p.zadd(k('carga'), { nx: true }, { score: ms, member: play });
    p.sadd(k('jog'), u);
  } else if (ev.e === 'tempo') {
    const s = inteiro(ev.s, 0, 24 * 3600);
    if (s === null) return false;
    p.zadd(k('pt'), { gt: true }, { score: s, member: play });
    for (const x of MARCOS) if (s >= x) p.sadd(k('f' + x), u);
  } else if (ev.e === 'crash') {
    const f = ev.f === 'carga' ? 'crc' : ev.f === 'jogo' ? 'crj' : null;
    if (!f) return false;
    p.sadd(k(f), play);
    p.sadd(k(f + 'u'), u);
  } else if (ev.e === 'missao') {
    const modo = MODOS.includes(ev.m) ? ev.m : null;
    const tipo = TIPO.test(ev.t || '') ? ev.t : null;
    const df = DIFS.includes(ev.df) ? ev.df : null;
    if (!modo || !tipo || !df) return false;
    const base = `${modo}|${tipo}|${df}|`;
    if (ev.k === 'ini') {
      p.hincrby(k('mi'), base + 'ini', 1);
      p.sadd(`${seg}:mj:${dia}:${modo}|${tipo}`, u);
      p.sadd(`${seg}:mjd:${dia}:${modo}|${tipo}|${df}`, u);
    } else if (ev.k === 'fim' && RESULTADOS.includes(ev.r)) {
      const s = inteiro(ev.s, 0, 24 * 3600), mo = inteiro(ev.mo, 0, 999);
      p.hincrby(k('mi'), base + ev.r, 1);
      if (s !== null) p.hincrby(k('mi'), base + 's_' + ev.r, s);
      if (mo) p.hincrby(k('mi'), base + 'mortes', mo);
      if (ev.r === 'ok') {
        p.sadd(`${seg}:mok:${dia}:${modo}|${tipo}`, u);
        p.sadd(`${seg}:mokd:${dia}:${modo}|${tipo}|${df}`, u);
      }
    } else return false;
  } else if (ev.e === 'passo') {
    p.sadd(`${seg}:ps:${dia}:${ev.n}`, u);
    if (ev.jogo === 'five-dawns' && ev.modo) {
      p.zadd(`${seg}:inicio:${dia}:${ev.modo}:${ev.n}`, { nx: true }, { score: Math.round(ev.ms), member: play });
      if (COM_CAUSA.includes(ev.n)) {
        const causa = CAUSAS_FIVE_DAWNS.includes(ev.causa) ? ev.causa : 'outra';
        p.hincrby(`${seg}:causa:${dia}:${ev.modo}:${ev.n}`, causa, 1);
      }
    }
  } else if (ev.e === 'perf') {
    // Five Dawns: faixa de FPS por play, para cruzar com o tempo de play (pt) da mesma play
    if (ev.jogo === 'five-dawns') p.zadd(`${seg}:fpsp:${dia}`, { nx: true }, { score: Number(ev.fb.slice(1)), member: play });
    p.sadd(`${seg}:fps:${dia}:${ev.fb}`, u);
    p.hincrby(k('q'), ev.q, 1);
    if (ev.sw === true) p.sadd(k('sw'), u);
    if (ORIGENS_NIVEL.includes(ev.qo)) p.hincrby(k('qo'), `${ev.q}|${ev.qo}|${ev.fb}`, 1);
    const lm = inteiro(ev.lm, 0, 10000);
    if (lm !== null) p.hincrby(k('qo'), `lm|${faixaTesteLeve(lm)}|${ev.fb}`, 1);
  } else if (ev.e === 'erro') {
    const m = typeof ev.m === 'string' && ev.m ? ev.m.slice(0, 160) : '?';
    p.lpush(`${seg}:erros`, JSON.stringify({ t: agora, m }));
    p.ltrim(`${seg}:erros`, 0, 199);
    p.hincrby(k('errc'), m.slice(0, 100), 1);
  }
  return true;
}
