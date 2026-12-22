/* Parte Diária pelo celular – Obra 1312 – versão 0.2.0 (briefing v2)
   Protótipo: login (SIMULADO), cabeçalho, efetivo por frente com pré-lista, atividades,
   pluviometria, conferência e IMPRESSÃO da PD com marca d'água, código e QR.
   Tudo fica no aparelho (IndexedDB). Nada é enviado pela internet nesta versão. */
'use strict';

const VERSAO = '1.0.5';
const HORARIO_PADRAO = { inicio: '07:00', almoco_inicio: '12:00', almoco_fim: '13:00', termino: '17:00' };
const HORAS_CHUVA = Array.from({ length: 24 }, (_, i) => (6 + i) % 24);
const LIMITE_PALAVRAS = 5000, LIMITE_CARACTERES = 32000;
const OBS_HE = 'HE';   // 1.0.1: hora extra (antes era EMPRESTADO); vai na OBSERVAÇÕES do efetivo
const MAX_FOTOS_PD = 20, LADO_FOTO = 1280, QUALIDADE_FOTO = 0.72;   // fotos do RDO: reduzidas, sem GPS
const STATUS_OK = new Set(['', 'PRESENTE', 'P', 'TRABALHANDO', 'OK']);

/* ------------------------------------------------------------------ utilidades */
const $ = (s, el = document) => el.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim().replace(/\s+/g, ' ');
const hojeISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const br = iso => iso ? iso.slice(0, 10).split('-').reverse().join('/') : '';
const min = h => { if (!h) return null; const [a, b] = h.split(':').map(Number); return a * 60 + b; };
/* turno da noite: término menor que o início = termina no dia seguinte (ex.: 19:00 às 05:00) */
const fimTurno = (i, t) => { const a = min(i), b = min(t); return (a == null || b == null) ? null : (b < a ? b + 1440 : b); };
const viraDia = (i, t) => min(i) != null && min(t) != null && min(t) < min(i);
const noTurno = (i, t, h) => { const a = min(i), b = fimTurno(i, t); let x = min(h);
  if (a == null || b == null || x == null) return true; if (b >= 1440 && x < a) x += 1440; return a <= x && x <= b; };
const chave = (data, enc) => data + '|' + norm(enc);
const clone = o => JSON.parse(JSON.stringify(o));
const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const dataLonga = iso => { const d = new Date(iso + 'T12:00:00'); return `${DIAS[d.getDay()]}, ${br(iso)}`; };
const palavras = t => (String(t || '').trim().match(/\S+/g) || []).length;
const agoraBR = (iso = new Date().toISOString()) => { const d = new Date(iso); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };

/* Mensagens nossas (Error criado no app) já vêm em português; as do navegador/sistema (em inglês) viram um texto nosso. */
const erroNosso = m => Object.assign(new Error(m), { nossa: true });
const emPortugues = (e, padrao) => (e && e.nossa) ? e.message : padrao;
function aviso(msg, ms = 2600) {
  const el = $('#aviso'); el.textContent = msg; el.hidden = false;
  clearTimeout(aviso.t); aviso.t = setTimeout(() => { el.hidden = true; }, ms);
}

async function sha256(txt) { return sha256Bytes(new TextEncoder().encode(txt)); }
async function sha256Bytes(bytes) {
  const b = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
}
/* JSON com chaves em ordem: o importador (Python) calcula o mesmo código para conferir */
function canonico(v) {
  if (Array.isArray(v)) return '[' + v.map(canonico).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonico(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}
function conteudoPD(p) {   // o que entra no código de conferência
  return {
    numero: p.numero, versao: p.versao, data: p.data, encarregado: p.encarregado,
    apontador: p.apontador?.nome || '', salvo_em: p.salvo_em,
    frentes: p.frentes.map(f => ({ n: f.n, frente: f.frente, inicio: f.inicio, almoco_inicio: f.almoco_inicio, almoco_fim: f.almoco_fim, termino: f.termino, atividade: f.atividade || '' })),
    equipe: p.equipe.map(x => ({ nome: x.nome, frente_n: x.frente_n, obs: x.obs || '' })),
    chuva: p.chuva, sem_chuva: !!p.sem_chuva, pesados: p.pesados, leves: p.leves,
    paralisacoes: p.paralisacoes, horas_extras: p.horas_extras, observacoes: p.observacoes || '',
  };
}

/* ------------------------------------------------------------------ banco no aparelho (IndexedDB) */
const BD = {
  db: null,
  abrir() {
    return new Promise((ok, erro) => {
      const r = indexedDB.open('pdblbw', 2);
      r.onupgradeneeded = () => {   // v1: cfg, pds · v2: log (registro de uso) e fotos (RDO)
        const db = r.result, tem = n => db.objectStoreNames.contains(n);
        if (!tem('cfg')) db.createObjectStore('cfg');
        if (!tem('pds')) db.createObjectStore('pds', { keyPath: 'id' }).createIndex('data', 'data');
        if (!tem('log')) db.createObjectStore('log', { keyPath: 'id', autoIncrement: true });
        if (!tem('fotos')) db.createObjectStore('fotos', { keyPath: 'id' }).createIndex('pd', 'pd');
      };
      r.onsuccess = () => { BD.db = r.result; ok(); };
      r.onerror = () => erro(r.error);
    });
  },
  _tx(loja, modo, fn) {
    return new Promise((ok, erro) => {
      const t = BD.db.transaction(loja, modo); const r = fn(t.objectStore(loja));
      t.oncomplete = () => ok(r && r.result); t.onerror = () => erro(t.error);
    });
  },
  ler: (loja, k) => BD._tx(loja, 'readonly', s => s.get(k)),
  gravar: (loja, v, k) => BD._tx(loja, 'readwrite', s => (k === undefined ? s.put(v) : s.put(v, k))),
  apagar: (loja, k) => BD._tx(loja, 'readwrite', s => s.delete(k)),
  todos: loja => BD._tx(loja, 'readonly', s => s.getAll()),
  porIndice: (loja, ind, v) => BD._tx(loja, 'readonly', s => s.index(ind).getAll(v)),
};

/* ------------------------------------------------------------------ registro (quem fez o quê, quando)
   Cada login, saída, PD salva, impressão, RDO, foto e exportação fica anotado no aparelho e vai junto
   no arquivo do dia (chave "registro"). No PC o importador junta tudo em REGISTRO_ACESSOS.csv. */
async function registrar(tipo, extra = {}) {
  const u = E.usuario || {};
  try {
    await BD.gravar('log', { quando: new Date().toISOString(), tipo, usuario: u.nome || '', email: u.email || '',
      perfil: u.perfil || '', aparelho: E.aparelho || '', versao_app: VERSAO, ...extra });
  } catch (e) { console.warn('registro', e); }
}
const refPD = p => ({ pd_numero: p.numero, pd_versao: p.versao, codigo: p.codigo || '', data_pd: p.data, encarregado: p.encarregado });

/* ------------------------------------------------------------------ estado */
const E = {
  listas: null, usuario: null, aparelho: '', data: hojeISO(), pds: [],
  pd: null, passo: 0, filtroEnc: '', buscaPessoa: '', frenteSel: 1, tela: 'inicio',
  cad: new Map(), google: null, pedido: null, conf: new Map(), confPD: '', confDiaAp: '', confErro: '',
  modoAdmin: (() => { try { return localStorage.getItem('pdblbw_modo_admin') || ''; } catch (e) { return ''; } })(), confNuvem: new Set(), confDias: null, confBusca: '',
  confDec: new Map(),   // ADMIN: decisão (APROVADA/DEVOLVIDA) de cada PD do dia, vinda da nuvem
  decisoes: [],         // apontador: decisões das PDs que ele lançou (guardadas no aparelho)
};

async function carregar() {
  E.listas = (await BD.ler('cfg', 'listas')) || null;
  E.usuario = (await BD.ler('cfg', 'usuario')) || null;
  E.pedido = (await BD.ler('cfg', 'pedido_acesso')) || null;
  E.aparelho = (await BD.ler('cfg', 'aparelho')) || '';
  E.pds = (await BD.todos('pds')) || [];
  E.decisoes = (await BD.ler('cfg', 'decisoes')) || [];
  await limpezaLGPD();
  montarCadastro();
}

/* Guarda no aparelho só 1 semana (pedido do Planejamento + LGPD):
   - PD já exportada: apagada 7 dias depois da exportação (fica só a última de cada encarregado,
     para “Repetir texto de ontem” e a pré-lista);
   - rascunho nunca salvo: apagado 7 dias depois do dia da PD;
   - listas.json com mais de 7 dias: apagado (tem nomes e matrículas). Gere de novo no PC.
   O histórico completo fica no REGISTRO do administrativo (PC). */
const DIAS_GUARDA = 7;
async function limpezaLGPD() {
  const corte = Date.now() - DIAS_GUARDA * 86400000;
  const ultima = {};
  E.pds.filter(p => p.status === 'salva').forEach(p => { const k = norm(p.encarregado); if (!ultima[k] || p.data > ultima[k]) ultima[k] = p.data; });
  const velha = p => (p.exportado_em && Date.parse(p.exportado_em) < corte && ultima[norm(p.encarregado)] !== p.data) ||
    (p.status !== 'salva' && !p.versao && Date.parse(p.data + 'T23:59:59') < corte);
  const apagar = E.pds.filter(velha);
  for (const p of apagar) await BD.apagar('pds', p.id);
  if (apagar.length) E.pds = E.pds.filter(p => !velha(p));
  // fotos: exportadas há mais de 30 dias, ou de PD que já não existe no aparelho
  const ids = new Set(E.pds.map(p => p.id));
  for (const f of (await BD.todos('fotos')) || [])
    if ((f.exportada_em && Date.parse(f.exportada_em) < corte) || !ids.has(f.pd)) await BD.apagar('fotos', f.id);
  // registro: o que já foi exportado fica 30 dias; o que não foi espera a próxima exportação
  for (const r of (await BD.todos('log')) || []) if (r.exportado_em && Date.parse(r.exportado_em) < corte) await BD.apagar('log', r.id);
  if (E.listas?.gerado_em && Date.parse(E.listas.gerado_em) < corte) { await BD.apagar('cfg', 'listas'); E.listas = null; }
}

function montarCadastro() {
  E.cad = new Map();
  (E.listas?.pessoas || []).forEach(p => E.cad.set(norm(p.nome), p));
  $('#dlFrentes').innerHTML = (E.listas?.frentes || []).map(f => `<option value="${esc(f.nome)}">`).join('');
}

/* ------------------------------------------------------------------ usuários e permissões */
function usuariosDoApp() {
  const L = E.listas || {};
  if (L.usuarios?.length) return L.usuarios.filter(u => u.ativo !== false);
  // sem ADMIN: os apontadores da aba APONTADORES
  const nomes = [...new Set((L.apontadores || []).map(a => a.apontador).filter(n => n && n !== '*'))];
  return nomes.map(n => ({ nome: n, email: '', perfil: 'APONTADOR', ativo: true }));
}
function usuarioValido(u, data) {
  if (!u) return false;
  const google = loginGoogleLigado();
  // com o login Google ligado, só vale a entrada feita pelo Google, no mesmo dia (no dia seguinte entra de novo)
  if (google && (u.metodo !== 'google' || (u.entrou_em || '').slice(0, 10) !== hojeISO())) return false;
  // com a nuvem, a entrada só vale com a sessão da nuvem (quem entrou antes da 0.7.0 entra de novo uma vez)
  if (google && Nuvem.ligada() && !(u.sessao && u.sessao_expira > Date.now())) return false;
  const atual = google ? usuarioPorEmail(u.email) : usuariosDoApp().find(x => norm(x.nome) === norm(u.nome));
  if (!atual) return false;
  if (atual.de && data < atual.de) return false;
  if (atual.ate && data > atual.ate) return false;
  return true;
}
const usuarioPorEmail = email => { const e = String(email || '').toLowerCase().trim(); return e ? usuariosDoApp().find(x => (x.email || '').toLowerCase() === e) : null; };
const ehAdmin = () => norm(E.usuario?.perfil) === 'ADMIN';
const ordena = arr => arr.sort((a, b) => norm(a).localeCompare(norm(b)));

function encarregadosDoUsuario(data) {
  const L = E.listas || {};
  const todos = new Map();
  (L.encarregados || []).forEach(e => todos.set(norm(e.nome), e.nome));
  Object.keys(L.prelista || {}).concat(Object.keys(L.ultimos || {})).forEach(n => { if (!todos.has(norm(n))) todos.set(norm(n), n); });
  if (ehAdmin()) return ordena([...todos.values()]);
  const regras = (L.apontadores || []).filter(a => norm(a.apontador) === norm(E.usuario?.nome)
    && (!a.de || data >= a.de) && (!a.ate || data <= a.ate));
  if (regras.some(a => a.encarregado === '*')) return ordena([...todos.values()]);
  return ordena([...new Set(regras.map(a => todos.get(norm(a.encarregado)) || a.encarregado))]);
}

/* encarregado no mesmo modelo dos funcionários: nome da LISTA + função, matrícula e frente da Base */
function infoEnc(nome) {
  const e = (E.listas?.encarregados || []).find(x => norm(x.nome) === norm(nome));
  if (e && (e.funcao || e.na_base !== undefined)) return e;
  const p = E.cad.get(norm(nome));
  return { nome, funcao: p?.funcao || '', matricula: p?.matricula || '', frente_atual: p?.frente_atual || '', na_base: e?.na_base };
}
function encarregadosOutros(meus) {
  if (ehAdmin()) return [];
  const m = new Set(meus.map(norm));
  return (E.listas?.encarregados || []).map(e => e.nome).filter(n => !m.has(norm(n)));
}
const FUNCAO_LIDER = /ENCARREG|MESTRE|LIDER|SUPERVISOR/;
function encarregadosSoNaBase() {
  const naLista = new Set((E.listas?.encarregados || []).map(e => norm(e.nome)));
  return (E.listas?.pessoas || []).filter(p => FUNCAO_LIDER.test(norm(p.funcao)) && !/ADMINISTRATIV/.test(norm(p.funcao)) && !naLista.has(norm(p.nome)));
}

/* ------------------------------------------------------------------ navegação */
function ir(tela) { E.tela = tela; desenhar(); window.scrollTo(0, 0); }

function desenhar() {
  if (!E.listas && E.tela !== 'config') E.tela = Nuvem.ligada() ? 'login' : 'semlistas';
  else if (E.listas && (!E.usuario || !usuarioValido(E.usuario, E.data)) && !['config', 'verificar'].includes(E.tela)) E.tela = 'login';
  const t = E.tela;
  document.body.classList.toggle('modo-impressao', t === 'impressao' || t === 'rdo' || t === 'confpd' || t === 'confdia');
  $('#btVoltar').hidden = ['inicio', 'login', 'semlistas'].includes(t);
  $('#btMenu').hidden = t === 'impressao' || t === 'rdo';
  if (t !== 'rdo' && t !== 'pd') soltarURLs();
  $('#rodape').hidden = true; $('#rodape').innerHTML = '';
  ({ semlistas: telaSemListas, login: telaLogin, inicio: telaInicio, pd: telaPD, config: telaConfig,
     impressao: telaImpressao, rdo: telaRDO, verificar: telaVerificar, confpd: telaConfPD, confdia: telaConfDia })[t]();
}

/* ------------------------------------------------------------------ sem listas / login */
function telaSemListas() {
  $('#titulo').textContent = 'PD BLBW Terceirizados'; $('#subtitulo').textContent = '';
  $('#tela').innerHTML = `<div class="card vazio"><p><b>Primeiro passo:</b> carregar as listas da obra.</p>
    <p class="muted">No PC, rode “3 - Gerar listas”. Depois toque abaixo e escolha o arquivo <b>listas.json</b> no OneDrive.</p>
    <button class="bt prim grande" id="btListas">Atualizar listas</button></div><div class="versao">versão ${VERSAO}</div>`;
  $('#btListas').onclick = atualizarListas;
}

/* Login (v0.6.0): conta Google (Gmail) do celular da empresa + autorização do ADMIN.
   1. O apontador toca em "Entrar com Google". O app confere a assinatura do Google, o app de destino e a validade.
   2. E-mail autorizado (listas.json → usuarios) → entra. Recusado/revogado → bloqueado.
   3. E-mail novo → "Pedir acesso": gera PEDIDO_ACESSO_....json, que ele salva na pasta do OneDrive (como a exportação).
      No PC, o ADMIN roda "7 - Autorizar logins" e AUTORIZA ou RECUSA. O listas.json é atualizado na hora;
      o apontador toca em "Atualizar listas" e entra.
   Sem google_client_id no config.js → MODO TESTE (toca no nome). */
const GOOGLE_GSI = 'https://accounts.google.com/gsi/client';
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const loginGoogleLigado = () => !!(typeof CONFIG_LOGIN !== 'undefined' && CONFIG_LOGIN.google_client_id);
const b64url = s => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')), c => c.charCodeAt(0));
const jsonB64 = s => JSON.parse(new TextDecoder().decode(b64url(s)));

async function validarTokenGoogle(jwt) {
  const partes = String(jwt || '').split('.');
  if (partes.length !== 3) throw erroNosso('resposta do Google inválida');
  const [h, p, assinatura] = partes;
  const cab = jsonB64(h), d = jsonB64(p);
  if (cab.alg !== 'RS256') throw erroNosso('assinatura de tipo inesperado');
  const r = await fetch(GOOGLE_CERTS, { cache: 'no-store', credentials: 'omit' });
  if (!r.ok) throw erroNosso('não consegui conferir a entrada (sem internet?)');
  const k = ((await r.json()).keys || []).find(x => x.kid === cab.kid);
  if (!k) throw erroNosso('chave do Google não encontrada – tente de novo');
  const chaveG = await crypto.subtle.importKey('jwk', { kty: k.kty, n: k.n, e: k.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', chaveG, b64url(assinatura), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw erroNosso('assinatura do Google não confere');
  const agora = Date.now() / 1000;
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(d.iss)) throw erroNosso('a entrada não veio do Google');
  if (d.aud !== CONFIG_LOGIN.google_client_id) throw erroNosso('entrada feita para outro aplicativo');
  if (!(d.exp > agora - 300)) throw erroNosso('entrada vencida – entre de novo');
  if (d.email_verified !== true && d.email_verified !== 'true') throw erroNosso('e-mail da conta Google não verificado');
  if (CONFIG_LOGIN.dominio && String(d.hd || '').toLowerCase() !== CONFIG_LOGIN.dominio.toLowerCase())
    throw erroNosso(`use a conta da empresa (@${CONFIG_LOGIN.dominio})`);
  return { email: String(d.email || '').toLowerCase().trim(), nome: d.name || '', sub: d.sub || '' };
}

function situacaoEmail(email) {
  const e = String(email || '').toLowerCase().trim();
  const u = usuarioPorEmail(e);
  if (u) {
    if (u.de && E.data < u.de) return { st: 'periodo', u };
    if (u.ate && E.data > u.ate) return { st: 'periodo', u };
    return { st: 'ok', u };
  }
  const inativo = (E.listas?.usuarios || []).find(x => (x.email || '').toLowerCase() === e && x.ativo === false);
  if (inativo) return { st: 'recusado', quando: '', motivo: 'inativo no cadastro ADMIN' };
  const r = (E.listas?.acessos_recusados || []).find(x => x.email === e);
  if (r) return { st: 'recusado', quando: r.em || '', motivo: r.decisao === 'REVOGADO' ? 'acesso revogado' : 'pedido recusado' };
  return { st: 'novo' };
}

function carregarGSI() {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!E._gsi) E._gsi = new Promise((ok, erro) => {
    const sc = document.createElement('script'); sc.src = GOOGLE_GSI; sc.async = true;
    sc.onload = () => ok(); sc.onerror = () => { E._gsi = null; erro(new Error('sem internet')); };
    document.head.appendChild(sc);
  });
  return E._gsi;
}

async function entrarComo(u, extra = {}) {
  E.usuario = { nome: u.nome, email: (u.email || '').toLowerCase(), perfil: u.perfil || 'APONTADOR', entrou_em: new Date().toISOString(), ...extra };
  await BD.gravar('cfg', E.usuario, 'usuario');
  if (!E.aparelho) { E.aparelho = 'CELULAR-' + norm(u.nome).replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, ''); await BD.gravar('cfg', E.aparelho, 'aparelho'); }
  await BD.apagar('cfg', 'pedido_acesso'); E.pedido = null;
  await registrar('login', { detalhe: extra.metodo === 'google' ? 'Google' : 'modo teste' });
  E.google = null; aviso('Bem-vindo, ' + u.nome); ir('inicio');
  Nuvem.enviarPendentes();
}

async function respostaGoogle(resp) {
  try {
    const g = await validarTokenGoogle(resp?.credential);
    E.google = g;
    if (Nuvem.ligada()) return await entrarPelaNuvem(g, resp.credential);
    const s = situacaoEmail(g.email);
    if (s.st === 'ok') return entrarComo(s.u, { metodo: 'google', google_sub: g.sub });
    await registrar('login_negado', { email: g.email, detalhe: s.st === 'novo' ? 'e-mail sem autorização' : (s.motivo || 'fora do período') });
    desenhar();
  } catch (e) { aviso('Entrada não concluída: ' + emPortugues(e, 'não consegui conferir a conta Google. Tente de novo.'), 5000); desenhar(); }
}

/* com nuvem: quem decide é a nuvem (lê o listas.json mais novo); as listas descem junto */
async function entrarPelaNuvem(g, token) {
  aviso('Conferindo o acesso na nuvem…', 8000);
  const j = await Nuvem.chamar('entrar', { id_token: token });
  g.token = token;
  if (j.situacao !== 'ok') {
    E.google = { ...g, nuvem: { st: j.situacao, motivo: j.motivo || '', quando: j.quando || '' } };
    await registrar('login_negado', { email: g.email, detalhe: j.situacao === 'novo' ? 'e-mail sem autorização' : (j.motivo || 'fora do período') });
    aviso(j.situacao === 'novo' ? 'Este e-mail ainda não tem acesso' : 'Acesso bloqueado', 2500); desenhar(); return;
  }
  // sessão provisória só para baixar as listas; a definitiva fica gravada no entrarComo
  E.usuario = { ...j.usuario, metodo: 'google', sessao: j.sessao, sessao_expira: j.expira, entrou_em: new Date().toISOString() };
  try { await Nuvem.baixarListas(); }
  catch (e) { if (!E.listas) { E.usuario = null; throw e; } aviso('Entrou, mas as listas não baixaram: ' + emPortugues(e, 'tente de novo'), 4000); }
  return entrarComo(j.usuario, { metodo: 'google', google_sub: g.sub, sessao: j.sessao, sessao_expira: j.expira });
}

async function enviarPedidoAcesso() {
  const g = E.google; if (!g) return;
  const nome = $('#inPedNome').value.trim(), obs = $('#inPedObs').value.trim();
  if (nome.split(/\s+/).length < 2) { aviso('Escreva o nome completo'); return; }
  const agora = new Date().toISOString();
  if (Nuvem.ligada()) {
    try {
      const j = await Nuvem.chamar('pedido', { id_token: g.token, nome, observacao: obs.slice(0, 300) });
      if (j.situacao === 'ok') { aviso('Você já está autorizado: entre de novo.'); E.google = null; desenhar(); return; }
      E.pedido = { email: g.email, nome, pedido_em: agora, arquivo: j.arquivo || '(já enviado há menos de 1 hora)', nuvem: true };
      await BD.gravar('cfg', E.pedido, 'pedido_acesso');
      aviso('Pedido enviado ao administrador pela nuvem.', 4000); desenhar();
    } catch (e) {
      aviso('Pedido não enviado: ' + emPortugues(e, 'tente de novo'), 5000);
      if (e.codigo === 'token') { E.google = null; desenhar(); }
    }
    return;
  }
  const pedido = { formato: 'PD-BLBW-PEDIDO-ACESSO', versao_app: VERSAO, pedido_em: agora, email: g.email, nome_google: g.nome,
    nome_informado: nome, observacao: obs.slice(0, 300), aparelho: E.aparelho || '', google_sub: g.sub };
  const quando = agora.replace(/[-:T]/g, '').slice(0, 12);
  const arq = new File([JSON.stringify(pedido, null, 1)], `PEDIDO_ACESSO_${g.email.replace(/[^a-z0-9]+/g, '-')}_${quando}.json`, { type: 'application/json' });
  let ok = false;
  try { if (navigator.canShare && navigator.canShare({ files: [arq] })) { await navigator.share({ files: [arq], title: arq.name }); ok = true; } }
  catch (e) { if (e.name === 'AbortError') { aviso('Pedido não enviado'); return; } }
  if (!ok) { const a = document.createElement('a'); a.href = URL.createObjectURL(arq); a.download = arq.name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  E.pedido = { email: g.email, nome, pedido_em: agora, arquivo: arq.name };
  await BD.gravar('cfg', E.pedido, 'pedido_acesso');
  const antes = E.usuario; E.usuario = { nome, email: g.email, perfil: '' };
  await registrar('pedido_acesso', { detalhe: arq.name }); E.usuario = antes;
  aviso('Pedido gerado. Salve na pasta do OneDrive e avise o administrador.', 5000); desenhar();
}

function telaLogin() {
  $('#titulo').textContent = 'Entrar'; $('#subtitulo').textContent = 'PD BLBW Terceirizados';
  if (!loginGoogleLigado()) return telaLoginTeste();
  const g = E.google, s = g ? (g.nuvem || situacaoEmail(g.email)) : null;
  const ped = E.pedido, nuv = Nuvem.ligada();
  let corpo;
  if (g && s.st === 'novo') {
    const jaPediu = ped && ped.email === g.email;
    corpo = `<div class="alerta ATENCAO"><b>${esc(g.email)}</b> ainda não tem acesso ao app.</div>
      ${jaPediu ? `<div class="alerta OK">Pedido ${nuv ? 'enviado' : 'gerado'} em ${esc(agoraBR(ped.pedido_em))}${nuv ? '' : ` (${esc(ped.arquivo)})`}.
        Aguarde o administrador autorizar e depois ${nuv ? 'toque em <b>Já fui autorizado: entrar</b>' : 'toque em <b>Atualizar listas</b> e entre de novo'}.</div>` : ''}
      <label class="campo" for="inPedNome">Seu nome completo</label>
      <input type="text" id="inPedNome" value="${esc(jaPediu ? ped.nome : g.nome)}" autocomplete="name">
      <label class="campo" for="inPedObs">Função / observação (opcional)</label>
      <input type="text" id="inPedObs" maxlength="300" placeholder="ex.: apontador da frente Decantador">
      <button class="bt prim grande" id="btPedir" style="margin-top:10px">${jaPediu ? 'Gerar o pedido de novo' : 'Pedir acesso ao administrador'}</button>
      <p class="mini">${nuv ? 'O pedido (nome, e-mail, aparelho) vai direto para o administrador pela nuvem.'
        : 'O pedido é um arquivo pequeno (nome, e-mail, aparelho). Salve na <b>mesma pasta do OneDrive</b> onde vão as PDs.'}
        Quem autoriza: ${esc(CONFIG_LOGIN.contato_admin || 'o administrador')}.</p>
      ${nuv ? '<button class="bt" id="btOutra2" style="margin-top:8px">Já fui autorizado: entrar</button>'
        : '<button class="bt" id="btAtuListas" style="margin-top:8px">Já fui autorizado: Atualizar listas</button>'}
      <button class="bt" id="btOutra" style="margin-top:8px">Entrar com outra conta</button>`;
  } else if (g && (s.st === 'recusado' || s.st === 'periodo')) {
    corpo = `<div class="alerta BLOQUEIA"><b>${esc(g.email)}</b>: ${s.st === 'periodo' ? 'acesso fora do período liberado no cadastro ADMIN'
      : esc(s.motivo) + (s.quando ? ' em ' + esc(br(s.quando)) : '')}. Fale com ${esc(CONFIG_LOGIN.contato_admin || 'o administrador')}.</div>
      ${nuv ? '' : '<button class="bt" id="btAtuListas" style="margin-top:8px">Atualizar listas</button>'}
      <button class="bt" id="btOutra" style="margin-top:8px">Entrar com outra conta</button>`;
  } else {
    corpo = `<p>Entre com a <b>conta Google (Gmail) deste celular da empresa</b>.</p>
      ${E.usuario?.metodo === 'google' && !usuarioValido(E.usuario, E.data) ? `<p class="mini">A entrada vale só no dia: entre de novo hoje.</p>` : ''}
      <div id="gBotao" class="g-botao"><span class="muted">Carregando o botão do Google…</span></div>
      <p class="mini">Precisa de internet só nesta hora. Depois o app funciona o dia todo sem internet${nuv ? ' (as PDs sobem para a nuvem quando houver sinal)' : ''}.
        Primeiro acesso: o app mostra “Pedir acesso” e o administrador autoriza.</p>
      ${ped ? `<div class="alerta OK">Pedido de acesso de ${esc(ped.email)} enviado em ${esc(agoraBR(ped.pedido_em))}: aguardando o administrador.</div>
      ${nuv ? '' : '<button class="bt" id="btAtuListas" style="margin-top:8px">Atualizar listas</button>'}` : ''}`;
  }
  $('#tela').innerHTML = `<div class="card">${corpo}</div><div class="versao">versão ${VERSAO}</div>`;
  const on = (id, fn) => { const el = $('#' + id); if (el) el.onclick = fn; };
  on('btPedir', enviarPedidoAcesso);
  on('btAtuListas', () => $('#arqListas').click());
  on('btOutra', () => { E.google = null; try { google.accounts.id.disableAutoSelect(); } catch (e) { /* sem GSI */ } desenhar(); });
  on('btOutra2', () => { E.google = null; desenhar(); });
  if (!$('#gBotao')) return;
  carregarGSI().then(() => {
    const el = $('#gBotao'); if (!el) return;
    google.accounts.id.initialize({ client_id: CONFIG_LOGIN.google_client_id, callback: respostaGoogle,
      auto_select: false, cancel_on_tap_outside: true, ux_mode: 'popup', use_fedcm_for_prompt: true,
      ...(CONFIG_LOGIN.dominio ? { hd: CONFIG_LOGIN.dominio } : {}) });
    el.innerHTML = '';
    google.accounts.id.renderButton(el, { theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill', locale: 'pt-BR', width: 280 });
  }).catch(() => { const el = $('#gBotao'); if (el) el.innerHTML = `<div class="alerta ATENCAO">Sem internet: para entrar com o Google é preciso internet só agora.
    Ligue os dados móveis ou o Wi-Fi e <a href="#" id="lnTentar">tente de novo</a>.</div>`;
    const l = $('#lnTentar'); if (l) l.onclick = ev => { ev.preventDefault(); desenhar(); }; });
}

function telaLoginTeste() {
  const us = usuariosDoApp();
  $('#tela').innerHTML = `
    <div class="card"><div class="alerta ATENCAO"><b>MODO TESTE – entrada simulada.</b> Para usar na obra, coloque o ID do cliente Google
      no config.js (GUIA, Parte 6): aí cada apontador entra com o Gmail do celular e você autoriza no PC.</div>
      ${E.usuario && !usuarioValido(E.usuario, E.data) ? `<div class="alerta BLOQUEIA">${esc(E.usuario.nome)} está inativo ou fora do período no cadastro ADMIN.</div>` : ''}
      <ul class="lista-enc">${us.map((u, i) => `<li data-i="${i}"><div class="nome">${esc(u.nome)}
        <div class="info">${esc(u.perfil === 'ADMIN' ? 'ADMIN – só conferência (não lança)' : 'Apontador')}${u.email ? ' · ' + esc(u.email) : ''}</div></div>
        <span class="selo ${u.perfil === 'ADMIN' ? 'erro' : 'rasc'}">${esc(u.perfil)}</span></li>`).join('') || '<li class="muted">Nenhum usuário ativo no cadastro ADMIN.</li>'}</ul>
    </div><div class="versao">versão ${VERSAO}</div>`;
  $('#tela').querySelectorAll('li[data-i]').forEach(li => li.onclick = () => entrarComo(us[+li.dataset.i], { metodo: 'teste' }));
}

/* ------------------------------------------------------------------ início */
function pdDe(data, enc) { return E.pds.find(p => p.id === chave(data, enc)); }
/* BLBW: a PD só vai para a planilha com o OK do ADMIN. Decisão vale só para a MESMA versão/código. */
function decisaoDe(p) {
  if (!p || !p.codigo) return null;
  const d = (E.decisoes || []).filter(x => x.data === p.data && norm(x.encarregado) === norm(p.encarregado))
    .sort((a, b) => String(b.em).localeCompare(String(a.em)))[0];
  if (!d) return null;
  return { ...d, atual: String(d.codigo).toUpperCase() === String(p.codigo).toUpperCase() && Number(d.versao) === Number(p.versao) };
}
function seloConf(p) {
  if (!p || p.status !== 'salva' || !Nuvem.ligada()) return '';
  const d = decisaoDe(p);
  if (d && d.atual && d.decisao === 'APROVADA') return '<span class="selo ok">✅ conferida</span>';
  if (d && d.atual && d.decisao === 'DEVOLVIDA') return '<span class="selo erro">↩ devolvida</span>';
  return p.exportado_em ? '<span class="selo pend">🕓 aguarda OK</span>' : '';
}
function seloPD(p) {
  if (!p) return '<span class="selo pend">pendente</span>';
  if (p.status === 'salva') return `<span class="selos">${seloPDbase(p)}${seloConf(p)}</span>`;
  return seloPDbase(p);
}
function seloPDbase(p) {
  if (p.status === 'salva') return `<span class="selo ok">✓ lançada${p.versao > 1 ? ' v' + p.versao : ''}${p.impressoes?.some(i => i.versao === p.versao) ? ' · impressa' : ''}${Nuvem.ligada() ? (p.exportado_em ? ' · ☁' : ' · ⏳') : ''}</span>`;
  return p.versao ? '<span class="selo erro">alterada – salvar</span>' : '<span class="selo rasc">rascunho</span>';
}

function modoAdmin(m) { E.modoAdmin = m; try { localStorage.setItem('pdblbw_modo_admin', m); } catch (e) { /* sem localStorage */ } }
const daNuvemDe = (data, n) => (ehAdmin() ? E.conf.get(chave(data, n)) : null);
/* 1.0.5: ADMIN – PD do dia que já está na nuvem (de um apontador ou dele) e não tem cópia mais nova neste aparelho */
function soNaNuvem(data, n) { const c = daNuvemDe(data, n), l = pdDe(data, n);
  return c && !(l && (l.versao || 0) >= (c.versao || 0)) ? c : null; }

function telaInicio() {
  if (ehAdmin() && E.modoAdmin !== 'lancar') return telaConferencia();
  if (ehAdmin() && Nuvem.ligada() && !E.confNuvem.has(E.data) && E.confBusca !== E.data && Nuvem.sessao()) setTimeout(() => buscarConfNuvem(E.data, false), 0);
  $('#titulo').textContent = 'PD BLBW Terceirizados';
  $('#subtitulo').textContent = `${E.usuario.nome}${ehAdmin() ? ' (ADMIN)' : ''} · aparelho ${E.aparelho}`;
  const meus = encarregadosDoUsuario(E.data);
  const ok = n => pdDe(E.data, n)?.status === 'salva' || !!soNaNuvem(E.data, n);
  const lancadas = meus.filter(ok);
  const faltam = meus.filter(n => !ok(n));
  const pct = meus.length ? Math.round(100 * lancadas.length / meus.length) : 0;
  const f = norm(E.filtroEnc), partes = f ? f.split(' ') : [];
  // busca igual à de funcionários: primeiro nome, parte do nome, nome completo ou matrícula
  const casa = n => { if (!partes.length) return true; const i = infoEnc(n); const t = norm(n) + ' ' + norm(i.matricula);
    return partes.every(x => t.includes(x)); };
  const filtra = arr => arr.filter(casa);
  const item = n => {
    const p = pdDe(E.data, n), i = infoEnc(n);
    const info = p ? `${p.equipe.length} marcações · ${p.frentes.length} frente(s)` : `pré-lista: ${prelistaDe(n).length} pessoas`;
    const base = i.na_base === false ? '<span class="tag erro">fora da Base ativa</span>'
      : [i.funcao, i.matricula ? 'mat. ' + i.matricula : '', i.frente_atual ? 'na Base: ' + i.frente_atual : ''].filter(Boolean).map(esc).join(' · ');
    const nv = soNaNuvem(E.data, n);   // 1.0.5: PD que está na nuvem: toque = ver, conferir, imprimir ou ajustar
    if (nv) return `<li data-nuvem="${esc(chave(E.data, n))}"><div class="nome">${esc(n)}<div class="info">${base ? base + '<br>' : ''}${nv.equipe.length} marcações · ${nv.frentes.length} frente(s)<br>
      <span class="tag azul">☁ lançada por ${esc(nv.apontador?.nome || '—')} em ${esc(agoraBR(nv.salvo_em))}</span></div></div><span class="selos"><span class="selo ok">✓ lançada${nv.versao > 1 ? ' v' + nv.versao : ''} · ☁</span>${seloDecisaoAdmin(nv)}</span></li>`;
    return `<li data-enc="${esc(n)}"><div class="nome">${esc(n)}<div class="info">${base ? base + '<br>' : ''}${esc(info)}</div></div>${seloPD(p)}</li>`;
  };
  // encarregados da LISTA que não estão admitidos sem demissão na Base: separados (só os que já têm PD no dia ficam em cima)
  const fora = meus.filter(n => infoEnc(n).na_base === false && !pdDe(E.data, n));
  const normais = n => !fora.includes(n);
  const outros = partes.length ? encarregadosOutros(meus).filter(casa) : [];
  const soBase = partes.length ? encarregadosSoNaBase().filter(x => partes.every(t => norm(x.nome + ' ' + x.matricula).includes(t))) : [];
  const doDia = E.pds.filter(p => p.data === E.data && p.status === 'salva');
  const devolvidas = E.pds.filter(p => p.status === 'salva' && decisaoDe(p)?.atual && decisaoDe(p).decisao === 'DEVOLVIDA');
  $('#tela').innerHTML = `
    ${devolvidas.length ? `<div class="card"><h3>↩ Devolvidas pelo Planejamento (${devolvidas.length})</h3>
      <p class="mini">Corrija e salve de novo: a PD volta para a conferência. Enquanto não tiver o OK, ela NÃO vai para a planilha.</p>
      <ul class="lista-enc">${devolvidas.map(p => `<li data-dev="${esc(p.id)}"><div class="nome">${esc(p.encarregado)} · ${esc(br(p.data))}
        <div class="info">Motivo: <b>${esc(decisaoDe(p).motivo)}</b></div></div><span class="selo erro">corrigir</span></li>`).join('')}</ul></div>` : ''}
    <div class="card">
      <label class="campo" for="inData">Dia da Parte Diária</label>
      <input type="date" id="inData" value="${E.data}">
      <div class="placar">${E.data === hojeISO() ? 'Hoje' : br(E.data)}: ${lancadas.length} de ${meus.length} PDs lançadas
        <small>${dataLonga(E.data)} · ${ehAdmin() ? 'todos os encarregados' : 'seus encarregados'}</small></div>
      <div class="barra"><div style="width:${pct}%"></div></div>
    </div>
    ${ehAdmin() ? `<button class="bt grande" id="btIrConf">🔎 Voltar para a Conferência (ADMIN)</button>
      <p class="mini">${E.confBusca === E.data ? '☁ Buscando na nuvem as PDs dos apontadores… (pode levar até 1 minuto)'
        : E.confErro ? `<b>☁ Não leu a nuvem:</b> ${esc(E.confErro)} · <a href="#" id="lnReNuvem">tentar de novo</a>`
        : `☁ PDs da nuvem lidas: ${[...E.conf.values()].filter(x => x.data === E.data).length} · <a href="#" id="lnReNuvem">ler de novo</a>`}
        <br>A PD que você lançar também precisa do seu ✅ na Conferência para ir à planilha.</p>` : ''}
    <div class="card">
      <input type="search" id="inBuscaEnc" placeholder="Procurar encarregado..." value="${esc(E.filtroEnc)}">
      <p class="mini">Digite o primeiro nome, o nome completo ou a matrícula. Os nomes são os da aba LISTA da planilha (sem apelido).</p>
      <h3 style="margin-top:12px">Pendentes (${faltam.filter(normais).length})</h3>
      <ul class="lista-enc">${filtra(faltam.filter(normais)).map(item).join('') || '<li class="muted">Nenhuma.</li>'}</ul>
      <details ${f || lancadas.length ? 'open' : ''}><summary>Já lançadas (${lancadas.length})</summary>
        <ul class="lista-enc">${filtra(lancadas).map(item).join('')}</ul></details>
      ${fora.length ? `<details ${f && filtra(fora).length ? 'open' : ''}><summary>Fora da Base ativa (${fora.length})</summary>
        <div class="alerta ATENCAO">Estes nomes estão na aba LISTA da planilha, mas não aparecem como admitidos sem demissão na Base
          (demitido, apelido ou nome escrito diferente). Confira com o Planejamento antes de lançar.</div>
        <ul class="lista-enc">${filtra(fora).map(item).join('') || '<li class="muted">Nenhum com esse nome.</li>'}</ul></details>` : ''}
      ${outros.length ? `<p class="mini" style="margin-top:10px"><b>De outro apontador</b> (peça ao administrador se for lançar):
        ${outros.slice(0, 8).map(esc).join(' · ')}</p>` : ''}
      ${soBase.length ? `<p class="mini"><b>Na Base, mas fora da aba LISTA da planilha</b> (o Planejamento precisa incluir na LISTA antes):
        ${soBase.slice(0, 8).map(x => esc(x.nome) + (x.funcao ? ' – ' + esc(x.funcao) : '')).join(' · ')}</p>` : ''}
    </div>
    <div class="card">
      ${Nuvem.html()}
      <button class="bt grande" id="btImprTodas" ${doDia.length ? '' : 'disabled'}>Imprimir PDs do dia (${doDia.length})</button>
      <button class="bt grande" id="btRDOTodas" style="margin-top:8px" ${doDia.length ? '' : 'disabled'}>RDO do dia com fotos (${doDia.length})</button>
      <p class="mini">Imprimir e RDO são opcionais. A PD salva sobe para a nuvem e só vai para a planilha depois do <b>OK do Planejamento</b> (🕓 aguarda OK · ✅ conferida · ↩ devolvida).</p>
      ${Nuvem.ligada() ? `<button class="bt grande prim" id="btNuvem" style="margin-top:8px">☁ Enviar para a nuvem agora</button>
      <p class="mini">A PD salva já sobe sozinha. Este botão só força o envio (ex.: depois de ficar sem sinal).</p>
      <details><summary class="mini">Sem internet por muito tempo? Exportar arquivo</summary>
        <button class="bt" id="btExportar" style="margin-top:8px">Exportar dia em arquivo (${br(E.data)})</button>
        <p class="mini">Gera o arquivo e abre o “Compartilhar” (mande para o administrador).</p></details>`
      : `<button class="bt grande prim" id="btExportar" style="margin-top:8px">Exportar dia (${br(E.data)})</button>
      <p class="mini">Exportar: gera o arquivo do dia (e o das fotos, se houver) e abre o “Compartilhar” (OneDrive › ENTRADA).</p>`}
      <button class="bt grande" id="btListas">Atualizar listas</button>
      ${(E.listas.gerado_em || '').slice(0, 10) < hojeISO() ? `<div class="alerta ATENCAO">As listas são de ${esc(br(E.listas.gerado_em))}. Admitidos e demitidos
        mudam todo dia: toque em “Atualizar listas”${Nuvem.ligada() ? ' (o app busca na nuvem)' : ' (o PC gera um listas.json novo toda manhã)'}.</div>` : ''}
      <p class="mini">Listas de ${esc(br(E.listas.gerado_em) + ' ' + (E.listas.gerado_em || '').slice(11, 16))} ·
        Base de efetivo até ${esc(br(E.listas.data_base) || '—')} · ${E.listas.pessoas?.length || 0} pessoas</p>
    </div>
    <div class="versao">versão ${VERSAO}</div>`;
  $('#inData').onchange = e => { E.data = e.target.value || hojeISO(); desenhar(); };
  const bc = $('#btIrConf'); if (bc) bc.onclick = () => { modoAdmin('conf'); desenhar(); };
  const rn = $('#lnReNuvem'); if (rn) rn.onclick = ev => { ev.preventDefault(); E.confNuvem.delete(E.data); buscarConfNuvem(E.data); };
  $('#tela').querySelectorAll('.lista-enc li[data-nuvem]').forEach(li => li.onclick = () => { E.confPD = li.dataset.nuvem; E.voltarPara = 'inicio'; ir('confpd'); });
  $('#inBuscaEnc').oninput = e => { E.filtroEnc = e.target.value; const pos = e.target.selectionStart; desenhar(); const i = $('#inBuscaEnc'); i.focus(); i.setSelectionRange(pos, pos); };
  $('#tela').querySelectorAll('.lista-enc li[data-enc]').forEach(li => li.onclick = () => {
    const n = li.dataset.enc;
    if (infoEnc(n).na_base === false && !pdDe(E.data, n) &&
      !confirm(`${n} não está como admitido sem demissão na Base. Pode ser demitido, apelido ou nome escrito diferente.\n\nLançar a PD mesmo assim?`)) return;
    abrirPD(n);
  });
  $('#tela').querySelectorAll('li[data-dev]').forEach(li => li.onclick = () => {
    const p = E.pds.find(x => x.id === li.dataset.dev); if (!p) return; E.data = p.data; abrirPD(p.encarregado); });
  $('#btExportar').onclick = exportarDia;
  const bn = $('#btNuvem'); if (bn) bn.onclick = () => Nuvem.enviarPendentes(true);
  Nuvem.ligarEstado();
  $('#btImprTodas').onclick = () => imprimir(doDia.map(p => p.id));
  $('#btRDOTodas').onclick = () => abrirRDO(doDia.map(p => p.id));
  $('#btListas').onclick = atualizarListas;
}

/* ------------------------------------------------------------------ pré-lista */
function acharPorNome(obj, nome) { return obj?.[nome] || Object.entries(obj || {}).find(([k]) => norm(k) === norm(nome))?.[1]; }
function prelistaDe(enc) {
  const L = E.listas || {};
  const pre = acharPorNome(L.prelista, enc);
  if (pre?.length) return pre.filter(x => norm(x.nome) !== norm(enc));   // encarregado fica na coluna ENCARREGADO
  // sem Base Geral: última equipe do encarregado na planilha de PD
  const u = acharPorNome(L.ultimos, enc);
  return (u?.equipe || []).filter(x => norm(x.nome) !== norm(enc) && (!E.listas?.lgpd?.so_ativos || E.cad.has(norm(x.nome))))
    .map(x => { const c = E.cad.get(norm(x.nome)); return { nome: c?.nome || x.nome, funcao: c?.funcao || x.funcao, matricula: c?.matricula || '', frente: x.frente }; });
}
const statusDia = (nome, data) => (E.listas?.status_dia?.[data] || {})[norm(nome)] || '';

/* ------------------------------------------------------------------ abrir / nova PD */
function horarioPadrao(enc) {
  const H = E.listas?.horarios || {};
  return { ...HORARIO_PADRAO, ...(H['*'] || {}), ...(acharPorNome(H, enc) || {}) };
}

function novaPD(enc, data) {
  const L = E.listas || {};
  const minhas = E.pds.filter(p => norm(p.encarregado) === norm(enc) && p.data < data && p.status === 'salva').sort((a, b) => b.data.localeCompare(a.data));
  const u = acharPorNome(L.ultimos, enc);
  let src = [], origem = 'em branco';
  if (minhas[0] && (!u?.data || minhas[0].data >= u.data)) { src = minhas[0].frentes; origem = 'PD do aparelho de ' + br(minhas[0].data); }
  else if (u?.frentes?.length) { src = u.frentes; origem = 'planilha de PD, ' + br(u.data); }
  else {   // sem histórico: frentes da pré-lista
    src = [...new Set(prelistaDe(enc).map(x => x.frente).filter(Boolean))].map(f => ({ frente: f }));
    if (src.length) origem = 'pré-lista da Base de efetivo';
  }
  const H = horarioPadrao(enc);
  const frentes = src.slice(0, 6).map((f, i) => ({
    n: i + 1, frente: f.frente || '', inicio: f.inicio || H.inicio, almoco_inicio: f.almoco_inicio || H.almoco_inicio,
    almoco_fim: f.almoco_fim || H.almoco_fim, termino: f.termino || H.termino, atividade: '', atividade_anterior: f.atividade || '',
  }));
  if (!frentes.length) frentes.push({ n: 1, frente: '', ...H, atividade: '', atividade_anterior: '' });
  const seq = Math.abs([...norm(enc)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)) % 10000;
  return {
    id: chave(data, enc), data, encarregado: enc, numero: `PD-BLBW-${data.replace(/-/g, '')}-${String(seq).padStart(4, '0')}`,
    apontador: { nome: E.usuario.nome, email: E.usuario.email || '' }, aparelho: E.aparelho,
    status: 'rascunho', versao: 0, criado_em: new Date().toISOString(), salvo_em: '', origem,
    frentes, equipe: [], desmarcados: [], frentes_iniciadas: [],
    pesados: [], leves: [], sem_pesados: false, sem_leves: false, paralisacoes: [], horas_extras: [], chuva: [], sem_chuva: false,
    observacoes: '', fotos: [], alertas: [], impressoes: [], historico: [],
  };
}

async function abrirPD(enc) {
  let p = pdDe(E.data, enc);
  if (!p) { p = novaPD(enc, E.data); await salvarRascunho(p); }
  E.pd = clone(p); E.passo = 0; E.buscaPessoa = ''; E.frenteSel = 1; ir('pd');
}

async function salvarRascunho(p = E.pd) {
  if (!p) return;
  await BD.gravar('pds', clone(p));
  const i = E.pds.findIndex(x => x.id === p.id);
  if (i >= 0) E.pds[i] = clone(p); else E.pds.push(clone(p));
}
let tGravar;
function mudou() { if (E.pd.status === 'salva') E.pd.status = 'rascunho'; clearTimeout(tGravar); tGravar = setTimeout(() => salvarRascunho(), 400); }

/* ------------------------------------------------------------------ tela PD (passos) */
const PASSOS = ['Cabeçalho', 'Efetivo', 'Atividades', 'Equipamentos', 'Fotos', 'Chuva', 'Conferência'];

function telaPD() {
  const p = E.pd;
  $('#titulo').textContent = p.encarregado;
  $('#subtitulo').textContent = `${dataLonga(p.data)} · ${p.status === 'salva' ? 'lançada v' + p.versao : (p.versao ? 'alterada – falta SALVAR' : 'rascunho')}`;
  const dec = decisaoDe(p);
  const faixa = dec && dec.decisao === 'DEVOLVIDA' && (dec.atual || p.status !== 'salva')
    ? `<div class="alerta BLOQUEIA">↩ Devolvida pelo Planejamento (v${esc(dec.versao)}): <b>${esc(dec.motivo)}</b>${p.status === 'salva' ? '<br>Corrija e salve de novo.' : '<br>Depois de corrigir, SALVE: a nova versão volta para a conferência.'}</div>`
    : dec && dec.atual && dec.decisao === 'APROVADA' ? '<div class="alerta OK">✅ Conferida pelo Planejamento: liberada para a planilha. Se mudar algo, precisa de novo OK.</div>' : '';
  $('#tela').innerHTML = `${faixa}<div class="passos">${PASSOS.map((n, i) => `<button data-i="${i}" class="${i === E.passo ? 'atual' : ''}">${i + 1}. ${n}</button>`).join('')}</div><div id="corpo"></div>`;
  $('#tela').querySelectorAll('.passos button').forEach(b => b.onclick = () => irPasso(+b.dataset.i));
  [passoCabecalho, passoEfetivo, passoAtividades, passoEquipamentos, passoFotos, passoChuva, passoConferencia][E.passo]($('#corpo'));
  const r = $('#rodape'); r.hidden = false;
  if (E.passo < PASSOS.length - 1) {
    r.innerHTML = `${E.passo > 0 ? '<button class="bt" id="btAnt">‹ Voltar</button>' : ''}<button class="bt prim" id="btProx">Próximo: ${PASSOS[E.passo + 1]} ›</button>`;
    $('#btProx').onclick = () => irPasso(E.passo + 1);
  } else if (p.status === 'salva') {   // imprimir é opcional: a PD já está salva para a planilha
    r.innerHTML = `<button class="bt estreito" id="btAnt" aria-label="Voltar">‹</button><button class="bt" id="btImprimir">Imprimir PD</button><button class="bt" id="btRDO">RDO c/ fotos</button>`;
    $('#btImprimir').onclick = () => imprimir([p.id]);
    $('#btRDO').onclick = () => abrirRDO([p.id]);
  } else {
    r.innerHTML = `<button class="bt estreito" id="btAnt" aria-label="Voltar">‹</button><button class="bt prim" id="btSalvar">SALVAR</button><button class="bt" id="btSalvarImp">SALVAR E IMPRIMIR</button>`;
    $('#btSalvar').onclick = () => salvarPD(false);
    $('#btSalvarImp').onclick = () => salvarPD(true);
  }
  const ant = $('#btAnt'); if (ant) ant.onclick = () => irPasso(E.passo - 1);
}
function irPasso(i) { E.passo = i; desenhar(); window.scrollTo(0, 0); }

/* ---- 1. cabeçalho: dia, encarregado, frentes e horários */
function passoCabecalho(el) {
  const p = E.pd;
  el.innerHTML = `<div class="card"><div class="linha"><div><span class="mini">Dia</span><br><b>${br(p.data)}</b></div>
      <div><span class="mini">Encarregado</span><br><b>${esc(p.encarregado)}</b></div></div>
      <p class="mini">Frentes sugeridas de: ${esc(p.origem)}. Dia, encarregado e frentes valem para a PD inteira.</p></div>` +
    p.frentes.map(f => `
    <div class="card" data-n="${f.n}">
      <div class="linha"><h3>Frente ${f.n}</h3>${p.frentes.length > 1 ? `<button class="bt peq" data-acao="rem" style="flex:0">Remover</button>` : ''}</div>
      <input type="text" data-c="frente" value="${esc(f.frente)}" placeholder="Toque e escolha a frente de serviço" autocomplete="off">
      <ul class="busca-res lista-fr" hidden></ul>
      <div class="linha">
        <div><label class="campo">Início</label><input type="time" data-c="inicio" value="${f.inicio}"></div>
        <div><label class="campo">Término</label><input type="time" data-c="termino" value="${f.termino}"></div>
      </div>
      <div class="linha">
        <div><label class="campo">Almoço – início</label><input type="time" data-c="almoco_inicio" value="${f.almoco_inicio}"></div>
        <div><label class="campo">Almoço – término</label><input type="time" data-c="almoco_fim" value="${f.almoco_fim}"></div>
      </div>
      ${viraDia(f.inicio, f.termino) ? `<p class="mini"><b>Turno da noite:</b> termina no dia seguinte às ${esc(f.termino)}.</p>` : ''}
      <button class="bt peq" data-acao="semalm" type="button" style="margin-top:10px">${f.almoco_inicio || f.almoco_fim ? 'Sem almoço (turno acaba antes do almoço)' : 'Pôr o almoço de novo'}</button>
    </div>`).join('') +
    `<button class="bt grande" id="btMaisFrente">+ frente</button>`;
  el.querySelectorAll('.card[data-n]').forEach(card => {
    const f = p.frentes.find(x => x.n === +card.dataset.n);
    card.querySelectorAll('input[data-c]').forEach(inp => inp.onchange = () => {
      let v = inp.value;
      if (inp.dataset.c === 'frente') {
        const achou = (E.listas.frentes || []).find(x => norm(x.nome) === norm(v));
        if (achou) { v = achou.nome; inp.value = v; } else if (v) aviso('Frente fora da lista da PD: confira o nome.');
        if (p.frentes.some(x => x !== f && norm(x.frente) === norm(v))) { aviso('Esta frente já está na PD.'); inp.value = f.frente; return; }
      }
      f[inp.dataset.c] = v; mudou();
      if (inp.dataset.c === 'inicio' || inp.dataset.c === 'termino') desenhar();
    });
    card.querySelector('[data-acao=semalm]').onclick = () => {
      if (f.almoco_inicio || f.almoco_fim) { f.almoco_inicio = ''; f.almoco_fim = ''; }
      else { const H = horarioPadrao(p.encarregado); f.almoco_inicio = H.almoco_inicio || HORARIO_PADRAO.almoco_inicio; f.almoco_fim = H.almoco_fim || HORARIO_PADRAO.almoco_fim; }
      mudou(); desenhar();
    };
    const inpFr = card.querySelector('input[data-c=frente]'), ulFr = card.querySelector('.lista-fr');
    const mostraFr = () => {
      const todas = E.listas?.frentes || [];
      const partes = norm(inpFr.value).split(' ').filter(Boolean);
      const achou = todas.filter(x => partes.every(t => norm(x.nome).includes(t)));
      const lista = achou.length || !partes.length ? achou : todas;   // nada bateu: mostra todas
      ulFr.innerHTML = !todas.length ? '<li class="mini">Nenhuma frente na lista do app: volte ao início e toque em “Atualizar listas”.</li>'
        : lista.map((x, i) => `<li data-i="${i}"><b>${esc(x.nome)}</b>${x.macro ? `<br><small>${esc(x.macro)}</small>` : ''}</li>`).join('');
      ulFr.hidden = false;
      ulFr.querySelectorAll('li[data-i]').forEach(li => li.onpointerdown = ev => {
        ev.preventDefault(); inpFr.value = lista[+li.dataset.i].nome; ulFr.hidden = true; inpFr.blur(); inpFr.onchange();
      });
    };
    inpFr.onfocus = mostraFr; inpFr.oninput = mostraFr; inpFr.onclick = mostraFr;
    inpFr.onblur = () => setTimeout(() => { ulFr.hidden = true; }, 200);
    const rem = card.querySelector('[data-acao=rem]');
    if (rem) rem.onclick = () => {
      const n = p.equipe.filter(x => x.frente_n === f.n).length;
      if (!confirm(`Remover a frente ${f.n} (${f.frente || 'sem nome'})?${n ? ` As ${n} pessoas marcadas nela saem da PD.` : ''}`)) return;
      p.equipe = p.equipe.filter(x => x.frente_n !== f.n);
      p.frentes = p.frentes.filter(x => x !== f);
      const mapa = {}; p.frentes.forEach((x, i) => { mapa[x.n] = i + 1; x.n = i + 1; });
      p.equipe.forEach(x => { x.frente_n = mapa[x.frente_n]; });
      p.paralisacoes = p.paralisacoes.filter(x => mapa[x.frente_n]).map(x => ({ ...x, frente_n: mapa[x.frente_n] }));
      p.horas_extras = p.horas_extras.filter(x => mapa[x.frente_n]).map(x => ({ ...x, frente_n: mapa[x.frente_n] }));
      // equipamentos da frente removida vão para a frente 1 (o apontador confere no passo Equipamentos)
      for (const k of ['pesados', 'leves']) (p[k] || []).forEach(x => { x.frente_n = mapa[x.frente_n] || 1; });
      mudou(); desenhar();
    };
  });
  $('#btMaisFrente').onclick = () => {
    const f1 = p.frentes[0] || horarioPadrao(p.encarregado);
    p.frentes.push({ n: p.frentes.length + 1, frente: '', inicio: f1.inicio, almoco_inicio: f1.almoco_inicio, almoco_fim: f1.almoco_fim, termino: f1.termino, atividade: '', atividade_anterior: '' });
    mudou(); desenhar();
  };
}

/* ---- 2. efetivo por frente (pré-lista já marcada) */
/* Em que frente da PD a pessoa da pré-lista entra:
   1) a frente da Base Geral, se ela está nesta PD; 2) a frente em que estava na última PD do encarregado;
   3) a 1ª frente. (Na Base a frente nem sempre bate com a PD: ninguém fica de fora por isso.) */
function frenteAlvo(x, p) {
  const porNome = nome => p.frentes.find(f => norm(f.frente) === norm(nome))?.n;
  const u = acharPorNome(E.listas?.ultimos, p.encarregado);
  const naUltima = (u?.equipe || []).find(q => norm(q.nome) === norm(x.nome));
  return porNome(x.frente) || (naUltima && porNome(naUltima.frente)) || p.frentes[0]?.n || 1;
}

function iniciarFrentes(p) {
  // 1ª vez que o Efetivo abre: marca TODA a pré-lista (menos FALTA/ATESTADO/FÉRIAS); depois quem não veio é desmarcado
  if (p.prelista_aplicada) return;
  p.prelista_aplicada = true;
  prelistaDe(p.encarregado).forEach(x => {
    if (p.equipe.some(q => norm(q.nome) === norm(x.nome))) return;
    if (!STATUS_OK.has(norm(statusDia(x.nome, p.data)))) return;
    const c = E.cad.get(norm(x.nome));
    p.equipe.push({ nome: c?.nome || x.nome, funcao: c?.funcao || x.funcao || '', matricula: c?.matricula || x.matricula || '', frente_n: frenteAlvo(x, p), obs: '', origem: 'pré-lista', pendente_cadastro: !c });
  });
}

function emOutraPD(nome, p = E.pd) {
  if (!p) return [];   // 1.0.4: na Conferência do ADMIN não há PD aberta
  return E.pds.filter(x => x.data === p.data && x.id !== p.id && (x.equipe || []).some(q => norm(q.nome) === norm(nome))).map(x => x.encarregado);
}

function passoEfetivo(el) {
  const p = E.pd;
  if (p.frentes.some(f => !f.frente)) { el.innerHTML = '<div class="card alerta BLOQUEIA">Escolha o nome de todas as frentes no Cabeçalho antes do Efetivo.</div>'; return; }
  iniciarFrentes(p); salvarRascunho();
  if (!p.frentes.some(f => f.n === E.frenteSel)) E.frenteSel = 1;
  const f = p.frentes.find(x => x.n === E.frenteSel);
  const pre = prelistaDe(p.encarregado);
  // cada pessoa da pré-lista aparece numa frente só: onde está marcada, ou a frente sugerida (frenteAlvo)
  const ondeEsta = x => p.equipe.find(q => norm(q.nome) === norm(x.nome))?.frente_n || frenteAlvo(x, p);
  const naFrente = pre.filter(x => ondeEsta(x) === f.n);
  const outros = [];
  const marcadoAqui = nome => p.equipe.find(q => norm(q.nome) === norm(nome) && q.frente_n === f.n);
  const outraFrente = nome => p.equipe.filter(q => norm(q.nome) === norm(nome) && q.frente_n !== f.n).map(q => 'F' + q.frente_n);
  const adicionados = p.equipe.filter(q => q.frente_n === f.n && !naFrente.some(x => norm(x.nome) === norm(q.nome)));
  const todos = [...naFrente, ...adicionados, ...outros];
  const linha = (x, i) => {
    const m = marcadoAqui(x.nome); const st = statusDia(x.nome, p.data); const of = outraFrente(x.nome); const op = emOutraPD(x.nome);
    return `<div class="pessoa ${m ? '' : 'faltou'}" data-i="${i}">
      <input type="checkbox" class="ck" ${m ? 'checked' : ''} aria-label="Trabalhou">
      <div class="nm"><b>${esc(x.nome)}</b><small>${esc(x.funcao || '')}${x.matricula ? ' · mat. ' + esc(x.matricula) : ''}
        ${!STATUS_OK.has(norm(st)) ? ` <span class="tag">${esc(st)} na lista de presença</span>` : ''}
        ${of.length ? ` <span class="tag azul">também em ${of.join(', ')}</span>` : ''}
        ${op.length ? ` <span class="tag">na PD de ${esc(op.join(', '))}</span>` : ''}
        ${m?.pendente_cadastro ? ' <span class="tag">PENDENTE DE CADASTRO</span>' : ''}</small></div>
      ${m ? `<button class="tog emp ${norm(m.obs) === OBS_HE ? 'on' : ''}" data-acao="emp" type="button" title="Hora extra">HE</button>` : ''}
    </div>`;
  };
  const tot = n => p.equipe.filter(q => q.frente_n === n).length;
  let i0 = 0;
  const bloco = arr => arr.map(x => linha(x, i0++)).join('');
  const htmlNa = bloco(naFrente), htmlAdd = bloco(adicionados), htmlOut = bloco(outros);
  el.innerHTML = `
    <div class="abas-fr">${p.frentes.map(x => `<button data-n="${x.n}" class="${x.n === f.n ? 'atual' : ''}">F${x.n} ${esc(x.frente)}<b>${tot(x.n)}</b></button>`).join('')}</div>
    <p class="mini">Pré-lista: equipe da última PD de ${esc(p.encarregado)} + quem esteve com ele na Base nos últimos ${E.listas.dias_prelista || 3} dias (até ${br(E.listas.data_base) || '—'}). Só admitidos sem demissão; o encarregado não entra. Desmarque quem não estava.</p>
    <div class="card" style="padding:4px 8px">
      <div class="linha" style="padding:6px 4px"><b>F${f.n} – ${esc(f.frente)}: ${tot(f.n)} marcadas</b>
        ${naFrente.length ? `<button class="bt peq" id="btTodos" style="flex:0">${naFrente.every(x => marcadoAqui(x.nome)) ? 'Desmarcar todos' : 'Marcar todos'}</button>` : ''}</div>
      ${htmlNa || '<div class="vazio">Ninguém da pré-lista nesta frente.</div>'}${htmlAdd}
    </div>
    ${outros.length ? `<details class="card"><summary>Outros da pré-lista (${outros.length}) – frente fora desta PD</summary>${htmlOut}</details>` : ''}
    <div class="card">
      <h3>+ pessoa (admitidos sem demissão)</h3>
      <input type="search" id="inBusca" placeholder="Digite 3 letras do nome..." value="${esc(E.buscaPessoa)}" autocomplete="off">
      <label class="mini"><input type="checkbox" id="ckEmp"> marcar com HE (hora extra)</label>
      <ul class="busca-res" id="resBusca"></ul>
    </div>`;
  el.querySelectorAll('.abas-fr button').forEach(b => b.onclick = () => { E.frenteSel = +b.dataset.n; E.buscaPessoa = ''; desenhar(); });
  el.querySelectorAll('.pessoa').forEach(row => {
    const x = todos[+row.dataset.i];
    const ck = row.querySelector('.ck');
    const alterna = () => { if (marcadoAqui(x.nome)) desmarcar(x, f); else marcar(x, f); };
    ck.onclick = ev => { ev.preventDefault(); alterna(); };
    row.querySelector('.nm').onclick = alterna;
    const emp = row.querySelector('[data-acao=emp]');
    if (emp) emp.onclick = () => { const m = marcadoAqui(x.nome); m.obs = norm(m.obs) === OBS_HE ? '' : OBS_HE; mudou(); desenhar(); };
  });
  const bt = $('#btTodos');
  if (bt) bt.onclick = () => {
    const tudo = naFrente.every(x => marcadoAqui(x.nome));
    naFrente.forEach(x => (tudo ? desmarcar(x, f, true) : marcar(x, f, '', true)));
    mudou(); desenhar();
  };
  const inp = $('#inBusca');
  inp.oninput = () => { E.buscaPessoa = inp.value; mostrarBusca(f); };
  mostrarBusca(f);
}

function marcar(x, f, obs = '', emLote = false) {
  const p = E.pd;
  if (norm(x.nome) === norm(p.encarregado)) {
    if (!emLote) aviso('O encarregado não entra na equipe: ele já conta na coluna ENCARREGADO.', 4000);
    return false;
  }
  const st = statusDia(x.nome, p.data);
  const stRuim = !STATUS_OK.has(norm(st));
  if (stRuim && (emLote || !confirm(`${x.nome} aparece como ${st} na lista de presença de ${br(p.data)}.\nMarcar como trabalhando mesmo assim?`))) { if (!emLote) desenhar(); return false; }
  const c = E.cad.get(norm(x.nome));
  if (c?.demissao && c.demissao <= p.data && (emLote || !confirm(`${x.nome} tem demissão em ${br(c.demissao)}. Marcar mesmo assim?`))) { if (!emLote) desenhar(); return false; }
  const op = emOutraPD(x.nome);
  if (op.length && !emLote && !confirm(`${x.nome} já está na PD de ${op.join(', ')} neste dia. Marcar aqui também? (vai para conferência)`)) { desenhar(); return false; }
  p.desmarcados = p.desmarcados.filter(d => !(norm(d.nome) === norm(x.nome) && d.frente === norm(f.frente)));
  if (!p.equipe.some(q => norm(q.nome) === norm(x.nome) && q.frente_n === f.n))
    p.equipe.push({ nome: c?.nome || x.nome, funcao: c?.funcao || x.funcao || '', matricula: c?.matricula || x.matricula || '', frente_n: f.n, obs, origem: 'marcado', pendente_cadastro: !c, status_lista: stRuim ? st : '' });
  if (!emLote) { mudou(); desenhar(); }
  return true;
}
function desmarcar(x, f, emLote = false) {
  const p = E.pd;
  p.equipe = p.equipe.filter(q => !(norm(q.nome) === norm(x.nome) && q.frente_n === f.n));
  if (!p.desmarcados.some(d => norm(d.nome) === norm(x.nome) && d.frente === norm(f.frente))) p.desmarcados.push({ nome: x.nome, frente: norm(f.frente) });
  if (!emLote) { mudou(); desenhar(); }
}

function mostrarBusca(f) {
  const ul = $('#resBusca'); if (!ul) return;
  const q = norm(E.buscaPessoa);
  if (q.length < 3) { ul.innerHTML = ''; return; }
  const partes = q.split(' ');
  const p = E.pd, fr = norm(f.frente), en = norm(p.encarregado);
  // listas.pessoas = só ADMITIDOS e SEM DATA DE DEMISSÃO na Base (o PC atualiza todo dia)
  const achados = (E.listas.pessoas || []).filter(x => { const n = norm(x.nome); return n !== en && partes.every(t => n.includes(t)); })
    .sort((a, b) => (norm(b.frente_atual) === fr) - (norm(a.frente_atual) === fr) || (norm(b.enc_atual) === en) - (norm(a.enc_atual) === en) || norm(a.nome).localeCompare(norm(b.nome)))
    .slice(0, 60);
  const ondeNaPD = x => p.equipe.filter(q => norm(q.nome) === norm(x.nome)).map(q => 'F' + q.frente_n);
  ul.innerHTML = (achados.length ? `<li class="mini muted">${achados.length} pessoa(s) admitida(s) sem demissão. Confira a função e a frente para escolher a certa.</li>` : '') +
    achados.map((x, i) => { const ja = ondeNaPD(x);
      return `<li data-i="${i}"><b>${esc(x.nome)}</b>${ja.length ? ` <span class="tag">já nesta PD (${ja.join(', ')})</span>` : ''}<br>
      <small>${esc(x.funcao || 'sem função')}${x.matricula ? ' · mat. ' + esc(x.matricula) : ''}</small>
      ${x.frente_atual || x.enc_atual ? `<br><small>na Base: ${esc(x.frente_atual || '—')}${x.enc_atual ? ' · com ' + esc(x.enc_atual) : ''}${x.dia_atual ? ' (' + br(x.dia_atual) + ')' : ''}</small>` : ''}</li>`; }).join('') +
    `<li data-novo="1" class="mini">Não achei: incluir “${esc(E.buscaPessoa.trim().toUpperCase())}” como <b>PENDENTE DE CADASTRO</b></li>`;
  ul.querySelectorAll('li[data-i]').forEach(li => li.onclick = () => {
    const x = achados[+li.dataset.i];
    if (E.pd.equipe.some(q => norm(q.nome) === norm(x.nome) && q.frente_n === f.n)) { aviso('Já está marcado nesta frente'); return; }
    const emp = $('#ckEmp').checked; E.buscaPessoa = '';
    if (marcar(x, f, emp ? OBS_HE : '')) aviso(`${x.nome} incluído na F${f.n}`);
  });
  ul.querySelector('li[data-novo]').onclick = () => {
    if (!confirm('Esta pessoa não está na Base como admitida sem demissão. Na planilha ela daria “NÃO LOCALIZADO” até ser cadastrada. Incluir mesmo assim?')) return;
    const nome = E.buscaPessoa.trim().toUpperCase(); const emp = $('#ckEmp').checked; E.buscaPessoa = '';
    marcar({ nome, funcao: '' }, f, emp ? OBS_HE : '');
  };
}

/* ---- 3. atividades (um quadro por frente; 5.000 palavras e 32.000 caracteres) */
function contador(t) {
  const w = palavras(t), c = (t || '').length;
  const cls = (w > LIMITE_PALAVRAS * 0.9 || c > LIMITE_CARACTERES * 0.9) ? 'tag' : 'mini';
  return `<span class="${cls}">${w.toLocaleString('pt-BR')} / ${LIMITE_PALAVRAS.toLocaleString('pt-BR')} palavras · ${c.toLocaleString('pt-BR')} / ${LIMITE_CARACTERES.toLocaleString('pt-BR')} caracteres</span>`;
}
function limitar(t) {
  if (t.length > LIMITE_CARACTERES) { aviso('Limite de 32.000 caracteres (limite da célula do Excel)'); t = t.slice(0, LIMITE_CARACTERES); }
  if (palavras(t) > LIMITE_PALAVRAS) { aviso('Limite de 5.000 palavras'); t = (t.match(/\s*\S+/g) || []).slice(0, LIMITE_PALAVRAS).join(''); }
  return t;
}
function passoAtividades(el) {
  const p = E.pd;
  el.innerHTML = p.frentes.map(f => `
    <div class="card" data-n="${f.n}">
      <h3>F${f.n} – ${esc(f.frente || '(sem frente)')}</h3>
      <textarea data-c="atividade" placeholder="Toque no microfone do teclado e dite a atividade...">${esc(f.atividade)}</textarea>
      <div class="cont">${contador(f.atividade)}</div>
      ${f.atividade_anterior ? `<button class="bt peq" data-acao="rep">Repetir texto de ontem</button>
        <p class="mini">Ontem: ${esc(f.atividade_anterior.slice(0, 300))}${f.atividade_anterior.length > 300 ? '…' : ''}</p>` : ''}
      ${blocoOcorrencias(p, f)}
    </div>`).join('') +
    `<div class="card"><h3>Observações da PD</h3><textarea id="inObs" placeholder="Observações gerais (opcional)">${esc(p.observacoes)}</textarea></div>
     <datalist id="dlClassPar">${(E.listas?.classif_paralisacao || []).map(c => `<option value="${esc(c)}">`).join('')}</datalist>
     <p class="mini">Equipamentos: próxima etapa do app (a folha impressa já tem o lugar deles).</p>`;
  el.querySelectorAll('.card[data-n]').forEach(card => {
    const f = p.frentes.find(x => x.n === +card.dataset.n);
    const ta = card.querySelector('textarea'), ct = card.querySelector('.cont');
    ta.oninput = () => { const v = limitar(ta.value); if (v !== ta.value) ta.value = v; f.atividade = v; ct.innerHTML = contador(v); mudou(); };
    const rep = card.querySelector('[data-acao=rep]');
    if (rep) rep.onclick = () => { ta.value = f.atividade_anterior; ta.oninput(); ta.focus(); };
    ligarOcorrencias(card, p, f);
  });
  $('#inObs').oninput = e => { p.observacoes = e.target.value; mudou(); };
}

/* ---- 4. equipamentos (abas EQUIPAMENTOS PESADOS e EQUIPAMENTOS LEVES da planilha)
   Pesados: 1 linha por máquina (MÁQUINA, EMPRESA, MODELO/placa, CÓDIGO). Leves: EQUIPAMENTO + QUANTIDADE.
   Sugestões: o que já foi lançado na planilha (listas.json) e a última PD do encarregado. */
const TIPOS_EQ = {
  pesados: { titulo: 'Equipamentos pesados (máquinas)', item: 'máquina', sem: 'sem_pesados', semTxt: 'Sem equipamento pesado hoje',
    ex: 'ex.: ESCAVADEIRA, CAMINHAO MUNCK, GUINDASTE', modelo: true, qtd: '' },
  leves: { titulo: 'Equipamentos pequenos (ferramentas)', item: 'equipamento', sem: 'sem_leves', semTxt: 'Sem equipamento pequeno hoje',
    ex: 'ex.: LIXADEIRA, MAQUINA DE SOLDA, MARTELETE', modelo: false, qtd: '1' },
};
const maiusc = v => String(v || '').toUpperCase().replace(/\s+/g, ' ').trim();
function sugestoesEq(tipo) {
  const L = E.listas || {};
  const usados = (tipo === 'pesados' ? L.pesados_usados : L.leves_usados) || [];
  const nomes = [...new Set(usados.map(u => u.maquina).concat(L.equipamentos || []).filter(Boolean).map(maiusc))].sort();
  return { usados, nomes, empresas: [...new Set((L.empresas || []).map(maiusc))].sort() };
}
function ultimosEq(p, tipo) {   // equipamentos da última PD deste encarregado (listas.json)
  const u = acharPorNome(E.listas?.ultimos, p.encarregado);
  return ((u && u[tipo]) || []).filter(x => x.maquina);
}
function passoEquipamentos(el) {
  const p = E.pd;
  p.pesados = p.pesados || []; p.leves = p.leves || [];
  const opFrentes = n => p.frentes.map(f => `<option value="${f.n}" ${f.n === n ? 'selected' : ''}>F${f.n} – ${esc(f.frente || 'sem nome')}</option>`).join('');
  const bloco = tipo => {
    const T = TIPOS_EQ[tipo], lista = p[tipo], S = sugestoesEq(tipo), ult = ultimosEq(p, tipo);
    return `<div class="card" data-tipo="${tipo}"><h3>${T.titulo}</h3>
      <datalist id="dl_${tipo}">${S.nomes.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
      ${lista.map((x, i) => `<div class="eq" data-i="${i}">
        <div class="linha"><b>${i + 1}.</b><select data-c="frente_n">${opFrentes(x.frente_n)}</select>
          <button class="bt peq" data-acao="rem" style="flex:0" aria-label="Remover">✕</button></div>
        <input type="text" list="dl_${tipo}" data-c="maquina" value="${esc(x.maquina)}" placeholder="${T.ex}">
        <div class="linha">
          <div><label class="campo">Empresa</label><input type="text" list="dlEmpresas" data-c="empresa" value="${esc(x.empresa)}" placeholder="ex.: SGR"></div>
          ${T.modelo ? `<div><label class="campo">Modelo / placa</label><input type="text" data-c="modelo" value="${esc(x.modelo)}"></div>` : ''}
        </div>
        <div class="linha">
          <div><label class="campo">Código (se tiver)</label><input type="text" data-c="codigo" value="${esc(x.codigo)}"></div>
          <div><label class="campo">Quantidade</label><input type="number" inputmode="numeric" min="1" max="99" data-c="quantidade" value="${esc(x.quantidade)}"></div>
        </div>
        <input type="text" data-c="obs" maxlength="200" value="${esc(x.obs)}" placeholder="Observação (opcional)">
      </div>`).join('') || `<p class="muted">${p[T.sem] ? T.semTxt + '.' : 'Nenhum(a) ' + T.item + ' lançado(a).'}</p>`}
      <div class="linha" style="margin-top:8px"><button class="bt" data-acao="mais">+ ${T.item}</button>
        ${ult.length && !lista.length ? `<button class="bt" data-acao="repetir">Repetir da última PD (${ult.length})</button>` : ''}</div>
      ${!lista.length ? `<label class="mini" style="display:block;margin-top:8px"><input type="checkbox" data-acao="sem" ${p[T.sem] ? 'checked' : ''}> ${T.semTxt}</label>` : ''}
    </div>`;
  };
  el.innerHTML = `<datalist id="dlEmpresas">${sugestoesEq('pesados').empresas.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
    <div class="card"><p class="mini">Vai para as abas <b>EQUIPAMENTOS PESADOS</b> e <b>EQUIPAMENTOS LEVES</b> da planilha.
      Uma linha por máquina (pesados) ou por tipo de ferramenta com a quantidade (pequenos). Use os nomes da lista para não criar nomes diferentes.</p></div>
    ${bloco('pesados')}${bloco('leves')}`;
  el.querySelectorAll('.card[data-tipo]').forEach(card => {
    const tipo = card.dataset.tipo, T = TIPOS_EQ[tipo], lista = p[tipo];
    const novo = (x = {}) => ({ frente_n: x.frente_n || p.frentes[0]?.n || 1, codigo: maiusc(x.codigo), maquina: maiusc(x.maquina),
      empresa: maiusc(x.empresa), modelo: maiusc(x.modelo), quantidade: x.quantidade ? String(x.quantidade) : T.qtd, obs: x.obs || '' });
    card.querySelector('[data-acao=mais]').onclick = () => { lista.push(novo()); p[T.sem] = false; mudou(); desenhar();
      const ult = $(`.card[data-tipo=${tipo}] .eq:last-of-type input[data-c=maquina]`); if (ult) ult.focus(); };
    const rp = card.querySelector('[data-acao=repetir]');
    if (rp) rp.onclick = () => {
      ultimosEq(p, tipo).forEach(x => { const f = p.frentes.find(y => norm(y.frente) === norm(x.frente));
        lista.push(novo({ ...x, frente_n: f ? f.n : p.frentes[0]?.n })); });
      p[T.sem] = false; mudou(); desenhar(); aviso('Confira as frentes e as quantidades de hoje');
    };
    const sem = card.querySelector('[data-acao=sem]');
    if (sem) sem.onchange = () => { p[T.sem] = sem.checked; mudou(); desenhar(); };
    card.querySelectorAll('.eq').forEach(div => {
      const x = lista[+div.dataset.i];
      div.querySelector('[data-acao=rem]').onclick = () => { if (x.maquina && !confirm(`Remover ${x.maquina}?`)) return; lista.splice(+div.dataset.i, 1); mudou(); desenhar(); };
      div.querySelectorAll('[data-c]').forEach(inp => inp.onchange = () => {
        const c = inp.dataset.c; let v = inp.value;
        if (c === 'frente_n') v = +v;
        else if (c === 'quantidade') v = v ? String(Math.max(1, Math.min(99, Math.round(+v) || 1))) : '';
        else if (c !== 'obs') v = maiusc(v);
        x[c] = v; if (inp.value !== String(v)) inp.value = v;
        if (c === 'maquina' && v) {   // máquina conhecida: completa empresa/modelo se só houver 1 opção
          const ops = sugestoesEq(tipo).usados.filter(u => norm(u.maquina) === norm(v));
          if (ops.length === 1) { if (!x.empresa && ops[0].empresa) x.empresa = maiusc(ops[0].empresa); if (T.modelo && !x.modelo && ops[0].modelo) x.modelo = maiusc(ops[0].modelo); }
          if (!sugestoesEq(tipo).nomes.includes(v)) aviso(`${v} ainda não aparece na planilha: confira o nome`, 3000);
        }
        mudou(); if (c === 'maquina') desenhar();
      });
    });
  });
}

/* ---- 5. fotos das atividades (opcional) – saem no RDO, não vão para a planilha nem mudam a PD */
let URLS = [];
function soltarURLs() { URLS.forEach(u => URL.revokeObjectURL(u)); URLS = []; }
const urlDe = blob => { const u = URL.createObjectURL(blob); URLS.push(u); return u; };
const fotosDaPD = async id => ((await BD.porIndice('fotos', 'pd', id)) || []).sort((a, b) => a.anexada_em.localeCompare(b.anexada_em));

function passoFotos(el) {
  const p = E.pd;
  if (!p.frentes.some(f => f.n === E.frenteFoto)) E.frenteFoto = p.frentes[0]?.n || 1;
  el.innerHTML = `<div class="card"><h3>Fotos das atividades (opcional)</h3>
      <p class="mini">Tire na hora ou escolha da galeria. As fotos saem no <b>RDO</b> (relatório com fotos); não entram na planilha
        nem na folha da PD. São reduzidas e salvas <b>sem localização (GPS)</b>. Evite fotografar rostos de perto.</p>
      <label class="campo" for="selFrFoto">Frente das próximas fotos</label>
      <select id="selFrFoto">${p.frentes.map(f => `<option value="${f.n}" ${f.n === E.frenteFoto ? 'selected' : ''}>F${f.n} – ${esc(f.frente || '(sem frente)')}</option>`).join('')}</select>
      <div class="bts-lado" style="margin-top:10px"><button class="bt prim" id="btCam">📷 Tirar foto</button><button class="bt" id="btGal">🖼 Da galeria</button></div>
      <p class="mini" id="fotoStatus">até ${MAX_FOTOS_PD} fotos por PD</p></div>
    <div id="listaFotos" class="fotos-app"></div>`;
  $('#selFrFoto').onchange = e => { E.frenteFoto = +e.target.value; };
  $('#btCam').onclick = () => $('#arqFotoCam').click();
  $('#btGal').onclick = () => $('#arqFotoGal').click();
  desenharFotos();
}

async function desenharFotos() {
  const p = E.pd, box = $('#listaFotos'); if (!box) return;
  const fs = await fotosDaPD(p.id);
  soltarURLs();
  const st = $('#fotoStatus'); if (st) st.textContent = `${fs.length} de ${MAX_FOTOS_PD} fotos nesta PD`;
  box.innerHTML = fs.map(f => `<div class="foto-item" data-id="${esc(f.id)}"><img src="${urlDe(f.blob)}" alt="foto">
    <div class="fi-dados">
      <select data-c="frente_n">${p.frentes.map(x => `<option value="${x.n}" ${x.n === f.frente_n ? 'selected' : ''}>F${x.n} – ${esc(x.frente || '')}</option>`).join('')}</select>
      <input type="text" data-c="legenda" maxlength="160" value="${esc(f.legenda)}" placeholder="Legenda: o que a foto mostra">
      <div class="fi-meta">${f.origem === 'camera' ? 'câmera' : 'galeria'} · ${esc(agoraBR(f.tirada_em))}${f.tirada_em.slice(0, 10) !== p.data ? ' · <b>foto de outro dia</b>' : ''}${f.exportada_em ? ' · enviada' : ''}
        <button class="bt peq" data-acao="apagar" style="float:right">Apagar</button></div></div></div>`).join('')
    || '<div class="card muted">Nenhuma foto ainda.</div>';
  box.querySelectorAll('.foto-item').forEach(it => {
    const f = fs.find(x => x.id === it.dataset.id);
    it.querySelectorAll('[data-c]').forEach(c => c.onchange = async () => {
      f[c.dataset.c] = c.dataset.c === 'frente_n' ? +c.value : c.value.trim(); delete f.exportada_em; await BD.gravar('fotos', f);
    });
    it.querySelector('[data-acao=apagar]').onclick = async () => {
      if (!confirm('Apagar esta foto do aparelho?' + (f.exportada_em ? '\n(Ela já foi enviada: a cópia do administrativo continua guardada.)' : ''))) return;
      await BD.apagar('fotos', f.id); await registrar('foto_apagada', { ...refPD(p), foto: f.sha.slice(0, 12) }); desenharFotos();
    };
  });
}

/* reduz a foto (lado maior 1280 px, JPEG) – redesenhar no canvas também descarta EXIF/GPS */
async function reduzirFoto(file) {
  let img, url;
  try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch (e) {
    url = URL.createObjectURL(file);
    img = await new Promise((ok, erro) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => erro(new Error('não é uma imagem')); i.src = url; });
  }
  const k = Math.min(1, LADO_FOTO / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  if (url) URL.revokeObjectURL(url); if (img.close) img.close();
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', QUALIDADE_FOTO));
  if (!blob) throw erroNosso('não consegui converter a foto');
  return { blob, largura: c.width, altura: c.height };
}

async function anexarFotos(files, origem) {
  const p = E.pd; if (!p || !files.length) return;
  const ja = (await fotosDaPD(p.id)).length;
  const lista = [...files].slice(0, Math.max(0, MAX_FOTOS_PD - ja));
  if (lista.length < files.length) aviso(`Limite de ${MAX_FOTOS_PD} fotos por PD: ${files.length - lista.length} não entraram`, 4000);
  let ok = 0;
  for (const file of lista) {
    try {
      const r = await reduzirFoto(file);
      const sha = await sha256Bytes(await r.blob.arrayBuffer());
      const agora = new Date().toISOString();
      const tirada = origem === 'camera' || !file.lastModified ? agora : new Date(file.lastModified).toISOString();
      await BD.gravar('fotos', { id: p.id + '|' + sha.slice(0, 16), pd: p.id, pd_numero: p.numero, data: p.data, encarregado: p.encarregado,
        frente_n: E.frenteFoto || 1, legenda: '', origem, tirada_em: tirada, anexada_em: agora,
        por: E.usuario.nome, sha, bytes: r.blob.size, largura: r.largura, altura: r.altura, blob: r.blob });
      ok++;
    } catch (e) { aviso('Foto não anexada: ' + emPortugues(e, 'não consegui ler esta imagem.'), 4000); }
  }
  if (ok) { await registrar('foto_anexada', { ...refPD(p), detalhe: `${ok} foto(s) – ${origem}` }); aviso(`${ok} foto(s) anexada(s). Escreva a legenda.`); }
  if (E.tela === 'pd' && PASSOS[E.passo] === 'Fotos') desenharFotos();
}
$('#arqFotoCam').onchange = e => { const f = [...e.target.files]; e.target.value = ''; anexarFotos(f, 'camera'); };
$('#arqFotoGal').onchange = e => { const f = [...e.target.files]; e.target.value = ''; anexarFotos(f, 'galeria'); };

/* ---- paralisação e hora extra: 1 de cada por frente (igual à linha da planilha ATIVIDADES E OCORRÊNCIAS)
   Paralisação: JUSTIFICATIVA (texto) + CLASSIFICAÇÃO + início/término.
   Hora extra: JUSTIFICATIVA HORA EXTRA (texto livre; a planilha calcula a CAUSA pelas palavras) + início/término. */
const somaHora = (h, m) => { const t = (min(h) ?? 0) + m; return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
const duracao = (i, t) => { const d = fimTurno(i, t) - min(i); return i && t && d > 0 ? (d / 60).toFixed(2).replace('.', ',').replace(/,00$/, '') + ' h' : ''; };
function blocoOcorrencias(p, f) {
  const par = p.paralisacoes.find(x => x.frente_n === f.n), he = p.horas_extras.find(x => x.frente_n === f.n);
  const causas = E.listas?.causas_he?.length ? E.listas.causas_he : ['Conclusão de serviço', 'Concretagem', 'Organização e limpeza', 'Logística', 'Antecipação de serviço'];
  return `<div class="ocor">
    <label class="ck-linha"><input type="checkbox" data-oc="par" ${par ? 'checked' : ''}> Teve <b>paralisação</b> nesta frente</label>
    ${par ? `<div class="ocor-campos">
      <input type="text" data-par="motivo" maxlength="300" value="${esc(par.motivo)}" placeholder="Motivo (ex.: chuva forte, falta de energia)">
      <input type="text" data-par="classificacao" list="dlClassPar" value="${esc(par.classificacao)}" placeholder="Classificação (ex.: CONDIÇÕES CLIMÁTICAS)">
      <div class="horas2"><label>Início<input type="time" data-par="inicio" value="${par.inicio}"></label>
        <label>Término<input type="time" data-par="termino" value="${par.termino}"></label><span class="tot">${duracao(par.inicio, par.termino)}</span></div></div>` : ''}
    <label class="ck-linha"><input type="checkbox" data-oc="he" ${he ? 'checked' : ''}> Teve <b>hora extra</b> nesta frente</label>
    ${he ? `<div class="ocor-campos">
      <input type="text" data-he="justificativa" maxlength="300" value="${esc(he.justificativa)}" placeholder="Causa da hora extra (texto livre)">
      <div class="chips">${causas.map(c => `<button class="chip" data-causa="${esc(c)}">${esc(c)}</button>`).join('')}</div>
      <div class="horas2"><label>Início<input type="time" data-he="inicio" value="${he.inicio}"></label>
        <label>Término<input type="time" data-he="termino" value="${he.termino}"></label><span class="tot">${duracao(he.inicio, he.termino)}</span></div>
      <p class="mini">Ex.: das 17h às 18h = 1 hora. A planilha calcula a causa pelo texto.</p></div>` : ''}
  </div>`;
}
function ligarOcorrencias(card, p, f) {
  card.querySelectorAll('[data-oc]').forEach(ck => ck.onchange = () => {
    const tipo = ck.dataset.oc;
    if (tipo === 'par') {
      if (ck.checked) p.paralisacoes.push({ frente_n: f.n, motivo: '', classificacao: '', inicio: '', termino: '' });
      else p.paralisacoes = p.paralisacoes.filter(x => x.frente_n !== f.n);
    } else {
      if (ck.checked) p.horas_extras.push({ frente_n: f.n, justificativa: '', inicio: f.termino || '17:00', termino: somaHora(f.termino || '17:00', 60) });
      else p.horas_extras = p.horas_extras.filter(x => x.frente_n !== f.n);
    }
    mudou(); const y = window.scrollY; desenhar(); window.scrollTo(0, y);
  });
  const par = p.paralisacoes.find(x => x.frente_n === f.n), he = p.horas_extras.find(x => x.frente_n === f.n);
  const tot = (el, o) => { const t = el.closest('.ocor-campos').querySelector('.tot'); if (t) t.textContent = duracao(o.inicio, o.termino); };
  card.querySelectorAll('[data-par]').forEach(el => el.oninput = () => { par[el.dataset.par] = el.dataset.par === 'classificacao' ? el.value.toUpperCase() : el.value; tot(el, par); mudou(); });
  card.querySelectorAll('[data-he]').forEach(el => el.oninput = () => { he[el.dataset.he] = el.value; tot(el, he); mudou(); });
  card.querySelectorAll('[data-causa]').forEach(b => b.onclick = () => {
    const i = card.querySelector('[data-he=justificativa]'); i.value = b.dataset.causa.toUpperCase(); he.justificativa = i.value; mudou(); i.focus();
  });
}

/* ---- 6. chuva (horas 6h às 5h) */
function passoChuva(el) {
  const p = E.pd;
  el.innerHTML = `<div class="card"><h3>Pluviometria – toque nas horas em que choveu</h3>
    <div class="grade-chuva">${HORAS_CHUVA.map(h => `<button data-h="${h}" class="${p.chuva.includes(h) ? 'on' : ''}">${h}h</button>`).join('')}</div>
    <p class="mini">${p.chuva.length ? `${p.chuva.length} hora(s) com chuva` : (p.sem_chuva ? 'Marcado: SEM CHUVA' : 'Ainda não preenchido')}. Vale para todas as frentes da PD.</p>
    <button class="bt grande ${p.sem_chuva ? 'prim' : ''}" id="btSemChuva">${p.sem_chuva ? '✓ ' : ''}Sem chuva</button></div>`;
  el.querySelectorAll('.grade-chuva button').forEach(b => b.onclick = () => {
    const h = +b.dataset.h; p.sem_chuva = false;
    p.chuva = p.chuva.includes(h) ? p.chuva.filter(x => x !== h) : [...p.chuva, h].sort((a, c) => HORAS_CHUVA.indexOf(a) - HORAS_CHUVA.indexOf(c));
    mudou(); desenhar();
  });
  $('#btSemChuva').onclick = () => { p.chuva = []; p.sem_chuva = true; mudou(); irPasso(PASSOS.length - 1); };
}

/* ---- 7. conferência */
function conferir(p) {
  const al = []; const B = 'BLOQUEIA', A = 'ATENCAO';
  const fl = new Set((E.listas?.frentes || []).map(f => norm(f.nome)));
  if (!p.frentes.length) al.push([B, 'PD sem frente de serviço']);
  p.frentes.forEach(f => {
    const r = `Frente ${f.n}`;
    if (!f.frente) al.push([B, `${r}: escolha a frente de serviço`]);
    else if (fl.size && !fl.has(norm(f.frente))) al.push([A, `${r}: “${f.frente}” não está na lista de frentes da PD`]);
    if (!f.inicio || !f.termino) al.push([B, `${r}: falta hora de início ou término`]);
    else if (min(f.termino) === min(f.inicio)) al.push([B, `${r}: início e término iguais (${f.inicio})`]);
    else if (viraDia(f.inicio, f.termino)) al.push([A, `${r}: turno da noite – começa ${f.inicio} e termina no dia seguinte às ${f.termino}`]);
    if (f.almoco_inicio && f.almoco_fim) {
      if (min(f.almoco_fim) === min(f.almoco_inicio)) al.push([B, `${r}: almoço com início e término iguais (ou toque em “Sem almoço”)`]);
      else if (f.inicio && f.termino && (!noTurno(f.inicio, f.termino, f.almoco_inicio) || !noTurno(f.inicio, f.termino, f.almoco_fim))) al.push([A, `${r}: almoço fora do expediente (se o turno acaba antes do almoço, toque em “Sem almoço”)`]);
    } else if (f.almoco_inicio || f.almoco_fim) al.push([A, `${r}: preencha início e término do almoço, ou toque em “Sem almoço”`]);
    if (!f.atividade?.trim()) al.push([A, `${r}: sem atividade`]);
    if (!p.equipe.some(x => x.frente_n === f.n)) al.push([A, `${r}: ninguém marcado`]);
  });
  const vistos = new Set();
  p.equipe.forEach(x => {
    if (norm(x.nome) === norm(p.encarregado)) al.push([B, `${x.nome} é o encarregado: não entra na equipe (já conta na coluna ENCARREGADO). Desmarque.`]);
    if (!p.frentes.some(f => f.n === x.frente_n)) al.push([B, `${x.nome}: frente ${x.frente_n} não existe`]);
    if (x.pendente_cadastro || !E.cad.has(norm(x.nome))) al.push([A, `${x.nome}: PENDENTE DE CADASTRO (daria NÃO LOCALIZADO)`]);
    if (x.status_lista) al.push([A, `${x.nome}: ${x.status_lista} na lista de presença, marcado como trabalhando`]);
    if (!vistos.has(norm(x.nome))) { vistos.add(norm(x.nome)); const op = emOutraPD(x.nome, p); if (op.length) al.push([A, `${x.nome} também na PD de ${op.join(', ')}`]); }
  });
  if (!p.chuva.length && !p.sem_chuva) al.push([A, 'Pluviometria não preenchida (toque em “Sem chuva” se não choveu)']);
  for (const [k, nome, sem] of [['pesados', 'Equipamento pesado', 'sem_pesados'], ['leves', 'Equipamento pequeno', 'sem_leves']]) {
    const lista = p[k] || [];
    if (!lista.length && !p[sem]) al.push([A, `${nome}: nada lançado (marque “Sem ${nome.toLowerCase()} hoje” se não teve)`]);
    const vistosEq = new Set();
    lista.forEach((x, i) => { const r = `${nome} ${i + 1}`;
      if (!x.maquina) al.push([B, `${r}: escreva o nome (ou remova a linha)`]);
      if (!p.frentes.some(f => f.n === x.frente_n)) al.push([B, `${r}: escolha a frente`]);
      if (k === 'leves' && !(+x.quantidade >= 1)) al.push([B, `${r} (${x.maquina || '—'}): falta a quantidade`]);
      const kk = norm([x.frente_n, x.maquina, x.empresa, x.modelo, x.codigo].join('|'));
      if (x.maquina && vistosEq.has(kk)) al.push([A, `${r}: ${x.maquina} repetido na mesma frente${k === 'leves' ? ' (some a quantidade numa linha só)' : ''}`]);
      vistosEq.add(kk); });
  }
  const periodo = (o, r, f) => {
    if (!o.inicio || !o.termino) al.push([B, `${r}: falta hora de início ou término`]);
    else if (min(o.termino) === min(o.inicio)) al.push([B, `${r}: início e término iguais (${o.inicio})`]);   // término menor = passa da meia-noite
    return f;
  };
  p.paralisacoes.forEach(x => { const r = `Paralisação F${x.frente_n}`; const f = p.frentes.find(y => y.n === x.frente_n);
    if (!x.motivo?.trim()) al.push([B, `${r}: escreva o motivo`]);
    if (!x.classificacao) al.push([A, `${r}: sem classificação`]);
    periodo(x, r);
    if (f && x.inicio && x.termino && (!noTurno(f.inicio, f.termino, x.inicio) || !noTurno(f.inicio, f.termino, x.termino))) al.push([A, `${r}: fora do horário da frente (${f.inicio}–${f.termino})`]); });
  p.horas_extras.forEach(x => { const r = `Hora extra F${x.frente_n}`;
    if (!x.justificativa?.trim()) al.push([B, `${r}: escreva a causa (texto livre)`]);
    periodo(x, r); });
  return al;
}

function passoConferencia(el) {
  const p = E.pd;
  const al = conferir(p);
  const horas = f => { const t = fimTurno(f.inicio, f.termino) - min(f.inicio) - (f.almoco_inicio && f.almoco_fim ? fimTurno(f.almoco_inicio, f.almoco_fim) - min(f.almoco_inicio) : 0); return (isNaN(t) || t < 0) ? '-' : (t / 60).toFixed(1).replace('.', ',') + ' h'; };
  const pessoas = new Set(p.equipe.map(x => norm(x.nome))).size;
  el.innerHTML = `
    <div class="card"><h3>${esc(p.encarregado)} – ${br(p.data)}</h3>
      <p class="mini">${esc(p.numero)} · apontador: ${esc(p.apontador?.nome)}</p>
      <table class="tab"><tr><th>Frente</th><th>Horário</th><th>Horas</th><th style="text-align:right">Pessoas</th></tr>
      ${p.frentes.map(f => `<tr><td>F${f.n} ${esc(f.frente)}</td><td>${f.inicio}–${f.termino}<br><span class="mini">almoço ${f.almoco_inicio}–${f.almoco_fim}</span></td><td>${horas(f)}</td><td class="n">${p.equipe.filter(x => x.frente_n === f.n).length}</td></tr>`).join('')}
      <tr><td colspan="3"><b>Pessoas diferentes</b></td><td class="n">${pessoas}</td></tr>
      <tr><td colspan="3">Com HE (hora extra)</td><td class="n">${p.equipe.filter(x => norm(x.obs) === OBS_HE).length}</td></tr>
      <tr><td colspan="3">Desmarcados da pré-lista</td><td class="n">${p.desmarcados.length}</td></tr>
      <tr><td colspan="3">Chuva</td><td class="n">${p.chuva.length ? p.chuva.length + ' h' : (p.sem_chuva ? 'sem chuva' : '—')}</td></tr>
      ${p.paralisacoes.map(x => `<tr><td colspan="3">Paralisação F${x.frente_n}: ${esc(x.motivo || '—')}<br><span class="mini">${esc(x.classificacao || 'sem classificação')} · ${x.inicio || '?'}–${x.termino || '?'}</span></td><td class="n">${duracao(x.inicio, x.termino) || '—'}</td></tr>`).join('')}
      ${p.horas_extras.map(x => `<tr><td colspan="3">Hora extra F${x.frente_n}: ${esc(x.justificativa || '—')}<br><span class="mini">${x.inicio || '?'}–${x.termino || '?'}</span></td><td class="n">${duracao(x.inicio, x.termino) || '—'}</td></tr>`).join('')}
      </table></div>
    <div class="card"><h3>Alertas (${al.length})</h3>
      ${al.length ? al.map(([n, m]) => `<div class="alerta ${n}">${n === 'BLOQUEIA' ? '⛔ ' : '⚠ '}${esc(m)}</div>`).join('') : '<div class="alerta OK">✓ Tudo certo</div>'}
      ${al.some(a => a[0] === 'BLOQUEIA') ? '<p class="mini">Corrija os itens ⛔ para poder salvar.</p>' : ''}
    </div>
    <div class="card"><h3>Fotos para o RDO</h3><p class="mini" id="nFotosConf">…</p></div>
    ${p.status === 'salva' ? `<div class="card"><div class="alerta OK">✓ PD salva. Ela vai para a planilha quando você tocar em “Exportar dia”.
      Imprimir é opcional: use “Imprimir PD” só se precisar da folha em papel.</div><h3>Lançada – versão ${p.versao}</h3>
      <p class="mini">Código de conferência: <b>${esc(p.codigo)}</b> · salva em ${agoraBR(p.salvo_em)}</p>
      <p class="mini">Impressões: ${p.impressoes.length ? p.impressoes.map(i => `${i.via}ª via v${i.versao} em ${agoraBR(i.quando)} por ${esc(i.por)}`).join(' · ') : 'nenhuma (não é obrigatório)'}</p></div>` : ''}`;
  BD.porIndice('fotos', 'pd', p.id).then(fs => { const el = $('#nFotosConf'); if (el) el.textContent = fs.length
    ? `${fs.length} foto(s) anexada(s)${fs.filter(f => !f.legenda).length ? ` · ${fs.filter(f => !f.legenda).length} sem legenda` : ''}. Saem no RDO, não na PD nem na planilha.`
    : 'Nenhuma foto. Opcional: passo 4 (Fotos).'; });
}

async function salvarPD(imprimirDepois = false) {
  const p = E.pd;
  const al = conferir(p);
  if (al.some(a => a[0] === 'BLOQUEIA')) { aviso('Há itens ⛔ na conferência. Corrija antes de salvar.'); return; }
  if (p.versao && !confirm(`Esta PD já foi lançada (versão ${p.versao}). Salvar como versão ${p.versao + 1}? A anterior fica marcada como SUBSTITUÍDA.`)) return;
  if (p.versao) p.historico.push({ versao: p.versao, codigo: p.codigo, salvo_em: p.salvo_em, substituida_em: new Date().toISOString() });
  p.status = 'salva'; p.versao = (p.versao || 0) + 1; p.salvo_em = new Date().toISOString();
  p.apontador = { nome: E.usuario.nome, email: E.usuario.email || '' };
  p.alertas = al.map(([n, m]) => `${n === 'BLOQUEIA' ? 'BLOQUEIA' : 'ATENÇÃO'}: ${m}`);
  p.codigo = (await sha256(canonico(conteudoPD(p)))).slice(0, 10);
  delete p.exportado_em;
  await salvarRascunho(p);
  await registrar('salvar', refPD(p));
  aviso(`PD salva (versão ${p.versao}) · código ${p.codigo}${Nuvem.ligada() ? ' · enviando para a nuvem' : ''}`);
  if (imprimirDepois) imprimir([p.id]); else desenhar();
  Nuvem.enviarPendentes();
}

/* ------------------------------------------------------------------ exportar dia */
function pdParaExportar(p) {
  const x = clone(p);
  x.frentes.forEach(f => delete f.atividade_anterior);
  delete x.id; delete x.status; delete x.frentes_iniciadas; delete x.prelista_aplicada;
  return x;
}
const b64 = blob => new Promise((ok, erro) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => erro(r.error); r.readAsDataURL(blob); });
/* monta o arquivo do dia (o mesmo formato do Compartilhar e da nuvem).
   soPendentes = só as PDs salvas ainda não enviadas (nuvem). Devolve null se não houver nada. */
const apArquivo = () => (norm(E.aparelho).replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'CELULAR').slice(0, 60);
const carimbo = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().replace(/[-:T]/g, '').slice(0, 14); };   // hora local
async function montarExportacao(data, soPendentes = false) {
  const pdsDia = E.pds.filter(p => p.data === data && p.status === 'salva' && (!soPendentes || !p.exportado_em));
  if (!pdsDia.length) return null;
  const agora = new Date().toISOString();
  await registrar(soPendentes ? 'enviar_nuvem' : 'exportar', { data_pd: data, detalhe: `${pdsDia.length} PD(s)` });
  const registro = ((await BD.todos('log')) || []).filter(r => !r.exportado_em);
  const pds = [];
  for (const p of pdsDia) {
    const x = pdParaExportar(p);
    const fl = await fotosDaPD(p.id);
    x.fotos = fl.length || !p.fotos_nuvem ? fl.map(f => ({ sha256: f.sha, frente_n: f.frente_n, legenda: f.legenda, tirada_em: f.tirada_em })) : p.fotos_nuvem;
    delete x.fotos_nuvem;
    pds.push(x);
  }
  const u = E.usuario || {};
  const conteudo = { formato: 'PD-BLBW', versao_app: VERSAO, aparelho: E.aparelho,
    usuario: { nome: u.nome || '', email: u.email || '', perfil: u.perfil || '', metodo: u.metodo || '' },   // sem a sessão da nuvem
    exportado_em: agora, data, listas_de: E.listas?.gerado_em || '', pds,
    registro: registro.map(r => { const c = { ...r }; delete c.id; delete c.exportado_em; return c; }) };
  const nome = soPendentes ? `PD_${data}_${apArquivo()}_${carimbo()}.json` : `PD_${data}_${apArquivo()}.json`;
  return { nome, conteudo, pds: pdsDia.map(p => ({ id: p.id, salvo_em: p.salvo_em })), registro };
}
async function itemFoto(p, f) {
  return { pd_numero: p.numero, pd_versao: p.versao, data: p.data, encarregado: p.encarregado,
    frente_n: f.frente_n, frente: p.frentes.find(x => x.n === f.frente_n)?.frente || '', legenda: f.legenda, origem: f.origem,
    tirada_em: f.tirada_em, anexada_em: f.anexada_em, por: f.por, sha256: f.sha, bytes: f.bytes, largura: f.largura, altura: f.altura,
    tipo: 'image/jpeg', base64: await b64(f.blob) };
}
async function pacoteFoto(p, f) {   // nuvem: 1 foto por arquivo (envio leve, mesmo formato FOTOS_)
  const conteudo = JSON.stringify({ formato: 'PD-BLBW-FOTOS', versao_app: VERSAO, aparelho: E.aparelho, exportado_em: new Date().toISOString(),
    data: p.data, fotos: [await itemFoto(p, f)] });
  return { nome: `FOTOS_${p.data}_${apArquivo()}_${carimbo()}_${f.sha.slice(0, 8).toLowerCase()}.json`, conteudo };
}

async function exportarDia() {
  const rasc = E.pds.filter(p => p.data === E.data && p.status !== 'salva').length;
  if (!E.pds.some(p => p.data === E.data && p.status === 'salva')) { aviso('Nenhuma PD salva em ' + br(E.data)); return; }
  const doDia = E.pds.filter(p => p.data === E.data && p.status === 'salva');
  if (rasc && !confirm(`${rasc} PD(s) ainda em rascunho não vão no arquivo. Exportar as ${doDia.length} salvas?`)) return;
  // fotos ainda não enviadas das PDs do dia (arquivo separado: o arquivo da PD continua leve)
  const fotos = [];
  for (const p of doDia) for (const f of await fotosDaPD(p.id)) if (!f.exportada_em) fotos.push([p, f]);
  const pk = await montarExportacao(E.data, false);
  const agora = pk.conteudo.exportado_em;
  const arqs = [new File([JSON.stringify(pk.conteudo, null, 1)], pk.nome, { type: 'application/json' })];
  if (fotos.length) {
    aviso('Preparando fotos...');
    const lista = [];
    for (const [p, f] of fotos) lista.push(await itemFoto(p, f));
    arqs.push(new File([JSON.stringify({ formato: 'PD-BLBW-FOTOS', versao_app: VERSAO, aparelho: E.aparelho, exportado_em: agora, data: E.data, fotos: lista })],
      `FOTOS_${E.data}_${apArquivo()}.json`, { type: 'application/json' }));
  }
  let ok = false;
  try { if (navigator.canShare && navigator.canShare({ files: arqs })) { await navigator.share({ files: arqs, title: pk.nome }); ok = true; } }
  catch (e) { if (e.name === 'AbortError') { aviso('Exportação cancelada'); return; } }
  if (!ok) for (const arq of arqs) {
    const a = document.createElement('a'); a.href = URL.createObjectURL(arq); a.download = arq.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  for (const p of doDia) { p.exportado_em = agora; await BD.gravar('pds', p); }
  for (const [, f] of fotos) { f.exportada_em = agora; await BD.gravar('fotos', f); }
  for (const r of pk.registro) { r.exportado_em = agora; await BD.gravar('log', r); }
  aviso(`${doDia.length} PD(s)${fotos.length ? ` e ${fotos.length} foto(s)` : ''} exportadas em ${pk.nome}`, 4000);
}

/* ------------------------------------------------------------------ impressão */
async function imprimir(ids) {
  const pds = ids.map(id => E.pds.find(p => p.id === id)).filter(p => p && p.status === 'salva');
  if (!pds.length) { aviso('Salve a PD antes de imprimir'); return; }
  const agora = new Date().toISOString();
  for (const p of pds) {
    const vias = p.impressoes.filter(i => i.versao === p.versao).length;
    p.impressoes.push({ quando: agora, por: E.usuario.nome, versao: p.versao, via: vias + 1, codigo: p.codigo });
    await salvarRascunho(p);
    await registrar('imprimir', { ...refPD(p), via: vias + 1 });
  }
  E.imprimindo = pds.map(p => p.id);
  E.voltarPara = E.tela;
  if (E.tela === 'pd') E.pd = clone(pds[0]);
  ir('impressao');
}

function telaImpressao() {
  $('#titulo').textContent = 'Impressão'; $('#subtitulo').textContent = `${E.imprimindo.length} PD(s)`;
  const pds = E.imprimindo.map(id => E.pds.find(p => p.id === id));
  $('#tela').innerHTML = `<div class="sem-print card"><p><b>Toque em IMPRIMIR</b>: escolha a impressora da obra ou “Salvar como PDF”.</p>
    <p class="mini">Na janela de impressão: papel A4, retrato, margens “Nenhuma”.</p>
    <button class="bt prim grande" id="btPrint">IMPRIMIR</button></div>
    <div id="folhas">${pds.map(p => Impressao.folhasPD(p, { url: urlVerificar(p), listas: E.listas })).join('')}</div>`;
  $('#btPrint').onclick = () => window.print();
}
const urlVerificar = p => `${location.origin}${location.pathname}#verificar=${encodeURIComponent(p.numero)}.v${p.versao}.${p.codigo}`;

/* ------------------------------------------------------------------ RDO (relatório com fotos) – opcional */
async function abrirRDO(ids) {
  const pds = ids.map(id => E.pds.find(p => p.id === id)).filter(p => p && p.status === 'salva');
  if (!pds.length) { aviso('Salve a PD antes de gerar o RDO'); return; }
  E.rdo = []; soltarURLs();
  for (const p of pds) {
    const fs = await fotosDaPD(p.id);
    E.rdo.push({ id: p.id, fotos: fs.map(f => ({ src: urlDe(f.blob), frente_n: f.frente_n, legenda: f.legenda, tirada_em: f.tirada_em, por: f.por, sha: f.sha })) });
    await registrar('rdo', { ...refPD(p), detalhe: `${fs.length} foto(s)` });
  }
  E.voltarPara = E.tela;
  ir('rdo');
}
function telaRDO() {
  $('#titulo').textContent = 'RDO com fotos'; $('#subtitulo').textContent = `${E.rdo.length} PD(s)`;
  const agora = new Date().toISOString();
  $('#tela').innerHTML = `<div class="sem-print card"><p><b>RDO – relatório de atividades com fotos.</b> Opcional: não substitui a PD e não vai para a planilha.</p>
    <p class="mini">Toque em IMPRIMIR e escolha a impressora ou “Salvar como PDF”. Papel A4, retrato, margens “Nenhuma”.</p>
    <button class="bt prim grande" id="btPrint">IMPRIMIR / SALVAR PDF</button></div>
    <div id="folhas">${E.rdo.map(r => { const p = E.pds.find(x => x.id === r.id);
      return RDO.folhasRDO(p, r.fotos, { url: urlVerificar(p), gerado_em: agora, por: E.usuario.nome, origem: 'pelo App PD BLBW' }); }).join('')}</div>`;
  $('#btPrint').onclick = () => window.print();
}

/* ------------------------------------------------------------------ verificar PD (QR) */
function telaVerificar() {
  $('#titulo').textContent = 'Verificar PD'; $('#subtitulo').textContent = '';
  const m = decodeURIComponent(location.hash).match(/verificar=([A-Z0-9-]+)\.v(\d+)\.([0-9A-F]+)/i);
  if (!m) { $('#tela').innerHTML = '<div class="card">Código inválido.</div>'; return; }
  const [, numero, versao, codigo] = m;
  const p = E.pds.find(x => x.numero === numero);
  let html = `<div class="card"><p><b>${esc(numero)}</b> · versão ${versao} · código ${esc(codigo)}</p>`;
  if (!p) html += '<div class="alerta ATENCAO">Esta PD não está neste aparelho. A conferência completa é feita no PC, pelo relatório do importador.</div>';
  else {
    const atual = String(p.versao) === versao;
    const cod = atual ? p.codigo : p.historico.find(h => String(h.versao) === versao)?.codigo;
    html += cod === codigo.toUpperCase() ? `<div class="alerta OK">✓ Código confere com o original salvo${atual ? '' : ' – esta versão foi SUBSTITUÍDA pela v' + p.versao}.</div>`
      : '<div class="alerta BLOQUEIA">⛔ Código NÃO confere: a folha não corresponde ao original salvo.</div>';
    html += `<p class="mini">${esc(p.encarregado)} · ${br(p.data)} · gerada por ${esc(p.apontador?.nome)} em ${agoraBR(p.salvo_em)}</p>
      <p class="mini">${p.frentes.map(f => `F${f.n} ${esc(f.frente)}: ${p.equipe.filter(x => x.frente_n === f.n).length} pessoas`).join(' · ')}</p>`;
  }
  $('#tela').innerHTML = html + '</div>';
}


/* ------------------------------------------------------------------ ADMIN: só conferência (v0.6.0)
   O ADMIN não lança nem altera PD. Ele abre os arquivos PD_....json que os apontadores exportaram
   (OneDrive › ENTRADA) e vê, para o dia: o que chegou, o que falta, quem lançou, se o código confere
   e os alertas de cada PD. Os arquivos ficam só na memória (fechou o app, sumiram). */
/* ADMIN com nuvem: busca as PDs do dia (e a lista de dias com PD) – só leitura, nada fica guardado no aparelho */
async function buscarConfNuvem(data, mostrar = true) {
  if (!Nuvem.sessao()) { aviso('A entrada de hoje venceu: entre de novo com o Google', 4000); return; }
  E.confBusca = data; if (E.tela === 'inicio') desenhar();
  try {
    const j = await Nuvem.chamar('pds', { sessao: Nuvem.sessao(), data, dias: 30 });
    E.confNuvem.add(data); E.confDias = j.dias || {};
    for (const d of j.conferencias || []) E.confDec.set(chave(d.data, d.encarregado), d);
    E.confBusca = ''; E.confErro = '';
    if (j.arquivos.length) await lerArquivosConferencia(j.arquivos.map(a => ({ name: a.nome, text: async () => a.conteudo })), 'nuvem');
    else { if (mostrar) aviso(`Nenhuma PD de ${br(data)} na nuvem`, 2500); desenhar(); }
  } catch (e) { E.confBusca = ''; E.confNuvem.add(data); E.confErro = emPortugues(e, 'tente de novo'); aviso('Não buscou: ' + E.confErro, 4000); desenhar(); }
}

async function lerArquivosConferencia(files, origem = 'arquivo') {
  let n = 0, ruins = [];
  for (const f of files) {
    try {
      const d = JSON.parse(await f.text());
      if (d.formato !== 'PD-BLBW') { if (!/^(FOTOS|PEDIDO)/i.test(f.name)) ruins.push(f.name); continue; }
      for (const p of d.pds || []) {
        if (!p?.numero || !Array.isArray(p.frentes) || !Array.isArray(p.equipe)) continue;
        p.impressoes = p.impressoes || []; p.historico = p.historico || [];
        p._arquivo = f.name; p._aparelho = d.aparelho || '';
        p._confere = (await sha256(canonico(conteudoPD(p)))).slice(0, 10) === String(p.codigo || '').toUpperCase();
        const k = chave(p.data, p.encarregado), velho = E.conf.get(k);
        const mesma = velho && (p.versao || 0) === (velho.versao || 0);
        // mesma versão em 2 arquivos: fica a que NÃO confere (para o ADMIN ver), senão a salva por último
        if (!velho || (p.versao || 0) > (velho.versao || 0) || (mesma && velho._confere && !p._confere) ||
          (mesma && p._confere === velho._confere && (p.salvo_em || '') > (velho.salvo_em || ''))) E.conf.set(k, p);
        n++;
      }
    } catch (e) { ruins.push(f.name); }
  }
  await registrar('conferencia', { detalhe: `${origem}: ${files.length} arquivo(s), ${n} PD(s)` });
  aviso(`${n} PD(s) carregada(s) para conferência${ruins.length ? ` · ${ruins.length} arquivo(s) ignorado(s)` : ''}`, 3500);
  desenhar();
}

function telaConferencia() {
  $('#titulo').textContent = 'Conferência (ADMIN)';
  $('#subtitulo').textContent = `${E.usuario.nome} · confere e, se precisar, lança`;
  const doDia = [...E.conf.values()].filter(p => p.data === E.data).sort((a, b) => norm(a.encarregado).localeCompare(norm(b.encarregado)));
  const nuv = Nuvem.ligada();
  const datas = [...new Set([...E.conf.values()].map(p => p.data).concat(Object.keys(E.confDias || {})))].sort().reverse().slice(0, 30);
  if (nuv && !E.confNuvem.has(E.data) && E.confBusca !== E.data && Nuvem.sessao()) setTimeout(() => buscarConfNuvem(E.data, false), 0);
  const com = new Set(doDia.map(p => norm(p.encarregado)));
  const esperados = (E.listas?.esperados?.length ? E.listas.esperados : (E.listas?.encarregados || []).filter(e => e.na_base !== false).map(e => e.nome))
    .map(e => typeof e === 'string' ? e : e.nome).filter(Boolean);
  const faltam = esperados.filter(n => !com.has(norm(n))).sort((a, b) => norm(a).localeCompare(norm(b)));
  const st = p => { const d = E.confDec.get(chave(p.data, p.encarregado)); return !d || !mesmaVersao(d, p) ? 'aguarda' : d.decisao; };
  const aprovadas = doDia.filter(p => st(p) === 'APROVADA').length, devolv = doDia.filter(p => st(p) === 'DEVOLVIDA').length;
  const aguardam = doDia.length - aprovadas - devolv;
  const resumo = p => { const al = conferir(p); return { b: al.filter(a => a[0] === 'BLOQUEIA').length, a: al.filter(a => a[0] === 'ATENCAO').length }; };
  const linha = p => { const r = resumo(p);
    const selo0 = !p._confere ? '<span class="selo erro">código NÃO confere</span>' : r.b ? `<span class="selo erro">${r.b} bloqueio(s)</span>`
      : r.a ? `<span class="selo pend">${r.a} atenção</span>` : '<span class="selo ok">✓ sem alerta</span>';
    const selo = `<span class="selos">${selo0}${seloDecisaoAdmin(p)}</span>`;
    return `<li data-conf="${esc(chave(p.data, p.encarregado))}"><div class="nome">${esc(p.encarregado)}
      <div class="info">${esc(p.numero)} v${esc(p.versao)} · ${p.equipe.length} marcações · ${p.frentes.length} frente(s)<br>
      lançada por ${esc(p.apontador?.nome || '—')} em ${esc(agoraBR(p.salvo_em))}</div></div>${selo}</li>`; };
  $('#tela').innerHTML = `
    <button class="bt grande prim" id="btIrLancar" style="margin-bottom:10px">✍ Lançar PD (todos os encarregados)</button>
    <div class="card">
      <label class="campo" for="inData">Dia</label>
      <input type="date" id="inData" value="${E.data}">
      ${datas.length > 1 ? `<p class="mini">${nuv ? 'Dias com PD na nuvem (últimos 30 dias)' : 'Dias nos arquivos abertos'}:
        ${datas.map(d => `<a href="#" data-dia="${d}">${br(d)}${E.confDias?.[d] ? ` (${E.confDias[d]})` : ''}</a>`).join(' · ')}</p>` : ''}
      <div class="placar">${dataLonga(E.data)}: ${doDia.length} PD(s) recebida(s)<small>${E.confBusca === E.data ? 'buscando na nuvem…'
        : `${faltam.length} encarregado(s) esperado(s) sem PD ${nuv ? 'na nuvem' : 'nos arquivos'}`}</small></div>
      ${nuv ? `<button class="bt prim grande" id="btConfNuvem" style="margin-top:8px">☁ Buscar de novo na nuvem (${br(E.data)})</button>
      <p class="mini">As PDs chegam da nuvem sozinhas quando o apontador salva. Abra cada PD, confira e toque em <b>✅ Conferido</b> ou <b>↩ Devolver</b>.
        Ao fechar o app os dados somem do aparelho. No PC, o “8 - Gravar na planilha” só grava as PDs com o seu OK.</p>
      <details><summary class="mini">Abrir arquivos PD_....json do computador</summary>
        <button class="bt" id="btAbrirConf" style="margin-top:8px">Abrir arquivos das PDs</button></details>`
      : `<button class="bt prim grande" id="btAbrirConf" style="margin-top:8px">Abrir arquivos das PDs (OneDrive › ENTRADA)</button>
      <p class="mini">Escolha um ou vários PD_....json. O app só lê: nada é alterado, e ao fechar o app os dados somem do aparelho.
        A conferência completa e o lançamento na planilha continuam no PC (“4 - Importar”).</p>`}
    </div>
    ${doDia.length ? `<div class="placar" style="margin:0 0 10px">${aguardam} aguardando o seu OK · ${aprovadas} conferida(s) · ${devolv} devolvida(s)
      <small>Só as ✅ conferidas vão para a planilha da BLBW (“8 - Gravar na planilha”).</small></div>` : ''}
    ${doDia.length ? (() => { const aps = {}; doDia.forEach(p => { const n = p.apontador?.nome || '—'; aps[n] = (aps[n] || 0) + 1; });
      return `<div class="card"><h3>🖨 Baixar / imprimir as PDs do dia</h3>
      ${aprovadas ? `<button class="bt prim grande" data-dia-print="__ok">✅ Só as conferidas (${aprovadas}) num PDF só</button>` : ''}
      <button class="bt grande" style="margin-top:6px" data-dia-print="">Todas as ${doDia.length} PD(s) de ${br(E.data)} num PDF só</button>
      ${Object.keys(aps).length > 1 ? `<div class="mini" style="margin-top:6px">Ou só as de um apontador:</div>
        ${Object.keys(aps).sort().map(n => `<button class="bt" style="margin-top:6px;width:100%" data-dia-print="${esc(n)}">${esc(n)} (${aps[n]})</button>`).join('')}` : ''}
      <p class="mini">Abre todas juntas: toque em IMPRIMIR e escolha a impressora ou “Salvar como PDF”.</p></div>`; })() : ''}
    <div class="card"><h3>Recebidas (${doDia.length})</h3>
      <ul class="lista-enc">${doDia.map(linha).join('') || `<li class="muted">Nenhuma PD deste dia ${nuv ? 'na nuvem' : 'nos arquivos abertos'}.</li>`}</ul></div>
    <div class="card"><details ${faltam.length && doDia.length ? 'open' : ''}><summary>Sem PD neste dia (${faltam.length})</summary>
      <p class="mini">Encarregados que tiveram PD nos últimos dias e não aparecem ${nuv ? 'na nuvem' : 'nos arquivos abertos'}.</p>
      <p class="mini">Toque no nome para lançar a PD você mesmo.</p>
      <ul class="lista-enc">${faltam.map(n => `<li data-lancar="${esc(n)}"><div class="nome">${esc(n)}<div class="info">${esc(infoEnc(n).funcao || '')}</div></div><span class="selo pend">sem PD</span></li>`).join('') || '<li class="muted">Nenhum.</li>'}</ul></details></div>
    <div class="card"><button class="bt grande" id="btListas">Atualizar listas</button>
      <p class="mini">Listas de ${esc(br(E.listas.gerado_em))} · ${E.listas.pessoas?.length || 0} pessoas · ${E.listas.encarregados?.length || 0} encarregados</p></div>
    <div class="versao">versão ${VERSAO}</div>`;
  $('#inData').onchange = e => { E.data = e.target.value || hojeISO(); desenhar(); };
  $('#tela').querySelectorAll('a[data-dia]').forEach(a => a.onclick = ev => { ev.preventDefault(); E.data = a.dataset.dia; desenhar(); });
  $('#btAbrirConf').onclick = () => $('#arqConf').click();
  const bcn = $('#btConfNuvem'); if (bcn) bcn.onclick = () => buscarConfNuvem(E.data);
  $('#btListas').onclick = atualizarListas;
  $('#tela').querySelectorAll('li[data-conf]').forEach(li => li.onclick = () => { E.confPD = li.dataset.conf; E.voltarPara = 'inicio'; ir('confpd'); });
  $('#tela').querySelectorAll('[data-dia-print]').forEach(b => b.onclick = () => { E.confDiaAp = b.dataset.diaPrint; ir('confdia'); });
  $('#btIrLancar').onclick = () => { modoAdmin('lancar'); E.filtroEnc = ''; desenhar(); };
  $('#tela').querySelectorAll('li[data-lancar]').forEach(li => li.onclick = () => { modoAdmin('lancar'); abrirPD(li.dataset.lancar); });
}

/* 1.0.4: ADMIN baixa/imprime de uma vez todas as PDs do dia que estão na nuvem (ou só as de um apontador) */
function telaConfDia() {
  const ap = E.confDiaAp || '', soOk = ap === '__ok';
  const okDe = p => { const d = E.confDec.get(chave(p.data, p.encarregado)); return !!d && mesmaVersao(d, p) && d.decisao === 'APROVADA'; };
  const pds = [...E.conf.values()].filter(p => p.data === E.data && (soOk ? okDe(p) : (!ap || (p.apontador?.nome || '—') === ap)))
    .sort((a, b) => norm(a.encarregado).localeCompare(norm(b.encarregado)));
  if (!pds.length) { ir('inicio'); return; }
  $('#titulo').textContent = `PDs de ${br(E.data)}`; $('#subtitulo').textContent = `${pds.length} PD(s)${soOk ? ' · só conferidas' : ap ? ' · ' + ap : ' · todas'}`;
  const ruins = pds.filter(p => !p._confere);
  $('#tela').innerHTML = `<div class="sem-print card"><p><b>Toque em IMPRIMIR</b>: escolha a impressora da obra ou “Salvar como PDF” (sai um arquivo só com as ${pds.length}).</p>
    <p class="mini">Na janela de impressão: papel A4, retrato, margens “Nenhuma”. Ordem: por encarregado.</p>
    ${ruins.length ? `<div class="alerta BLOQUEIA">⛔ Código NÃO confere em: ${ruins.map(p => esc(p.encarregado)).join(', ')}.</div>` : ''}
    <ul class="mini">${pds.map(p => `<li>${esc(p.encarregado)} – ${esc(p.numero)} v${esc(p.versao)}</li>`).join('')}</ul>
    <button class="bt prim grande" id="btPrintDia">IMPRIMIR / SALVAR PDF (${pds.length})</button></div>
    <div id="folhas">${pds.map(p => Impressao.folhasPD(p, { url: urlVerificar(p), listas: E.listas })).join('')}</div>`;
  $('#btPrintDia').onclick = async () => {
    for (const p of pds) await registrar('imprimir', { ...refPD(p), detalhe: 'lote do dia (ADMIN)' + (soOk ? ' – só conferidas' : ap ? ' – ' + ap : '') });
    window.print();
  };
}

function telaConfPD() {
  const p = E.conf.get(E.confPD);
  if (!p) { ir('inicio'); return; }
  $('#titulo').textContent = p.encarregado; $('#subtitulo').textContent = `${p.numero} v${p.versao} · conferência`;
  const al = conferir(p);
  $('#tela').innerHTML = `<div class="sem-print card">
      ${p._confere ? '<div class="alerta OK">✓ Código de conferência confere: o arquivo é o mesmo que o apontador salvou.</div>'
        : '<div class="alerta BLOQUEIA">⛔ Código NÃO confere: o arquivo foi alterado depois de salvo.</div>'}
      ${al.map(a => `<div class="alerta ${a[0]}">${esc(a[1])}</div>`).join('') || '<div class="alerta OK">Sem alertas.</div>'}
      <p class="mini">Arquivo ${esc(p._arquivo)} · aparelho ${esc(p._aparelho)} · lançada por ${esc(p.apontador?.nome || '—')}
        ${p.apontador?.email ? '(' + esc(p.apontador.email) + ')' : ''} em ${esc(agoraBR(p.salvo_em))}</p>
      ${painelDecisao(p, al)}
      <button class="bt grande" id="btPrintConf" style="margin-top:8px">Imprimir / salvar PDF desta PD</button>
      <p class="mini">Para corrigir: devolva com o motivo (o apontador corrige no celular dele) <b>ou</b> ajuste você mesmo.</p>
      <button class="bt grande" id="btAjustar" style="margin-top:8px">✏ Ajustar esta PD (salva como versão ${(p.versao || 0) + 1}, lançada por você)</button></div>
    <div id="folhas">${Impressao.folhasPD(p, { url: urlVerificar(p), listas: E.listas })}</div>`;
  $('#btPrintConf').onclick = async () => { await registrar('imprimir', { ...refPD(p), detalhe: 'cópia de conferência (ADMIN)' }); window.print(); };
  ligarDecisao(p);
  $('#btAjustar').onclick = () => ajustarDaNuvem(p);
}

/* 1.0.5: ADMIN ajusta uma PD que veio da nuvem: cópia local, mesma numeração; ao salvar vira a versão seguinte (e precisa de novo ✅) */
async function ajustarDaNuvem(c) {
  const local = pdDe(c.data, c.encarregado);
  if (local && local.status !== 'salva' && !confirm('Já existe um rascunho desta PD neste aparelho. Trocar pelo que está na nuvem?')) { modoAdmin('lancar'); E.data = c.data; return abrirPD(c.encarregado); }
  const x = clone(c);
  delete x._arquivo; delete x._aparelho; delete x._confere;
  x.fotos_nuvem = x.fotos || [];   // as fotos continuam nos arquivos FOTOS_ da nuvem
  x.fotos = [];
  Object.assign(x, { id: chave(c.data, c.encarregado), status: 'rascunho', aparelho: E.aparelho, prelista_aplicada: true,
    frentes_iniciadas: x.frentes.map(f => f.n), impressoes: x.impressoes || [], historico: x.historico || [], desmarcados: x.desmarcados || [] });
  x.frentes.forEach(f => { f.atividade_anterior = ''; });
  await salvarRascunho(x);
  E.pds = E.pds.filter(q => q.id !== x.id).concat([x]);
  await registrar('ajustar_nuvem', { ...refPD(x), detalhe: 'cópia da v' + c.versao + ' de ' + (c.apontador?.nome || '') });
  modoAdmin('lancar'); E.data = c.data;
  E.pd = clone(x); E.passo = 0; E.buscaPessoa = ''; E.frenteSel = 1; ir('pd');
  aviso(`Ajustando a versão ${c.versao}. Ao salvar vira a versão ${c.versao + 1}.`, 4000);
}

/* ------------------------------------------------------------------ BLBW: OK / DEVOLVER (ADMIN) */
const mesmaVersao = (d, p) => String(d.codigo || '').toUpperCase() === String(p.codigo || '').toUpperCase() && Number(d.versao) === Number(p.versao);
function seloDecisaoAdmin(p) {
  const d = E.confDec.get(chave(p.data, p.encarregado));
  if (d && mesmaVersao(d, p)) return d.decisao === 'APROVADA' ? '<span class="selo ok">✅ conferida</span>' : '<span class="selo erro">↩ devolvida</span>';
  return d ? '<span class="selo pend">🕓 nova versão: conferir</span>' : '<span class="selo pend">🕓 aguarda seu OK</span>';
}
function painelDecisao(p, al) {
  if (!Nuvem.ligada()) return '<div class="alerta ATENCAO">Sem nuvem: o OK só pode ser dado com a nuvem ligada.</div>';
  const d = E.confDec.get(chave(p.data, p.encarregado));
  const bloq = !p._confere || al.some(a => a[0] === 'BLOQUEIA');
  const sit = d && mesmaVersao(d, p)
    ? (d.decisao === 'APROVADA' ? `<div class="alerta OK">✅ Conferida por ${esc(d.por)} em ${esc(agoraBR(d.em))}: liberada para a planilha.</div>`
      : `<div class="alerta BLOQUEIA">↩ Devolvida por ${esc(d.por)} em ${esc(agoraBR(d.em))}: ${esc(d.motivo)}</div>`)
    : d ? `<div class="alerta ATENCAO">O apontador mandou a versão ${esc(p.versao)} depois da sua decisão (${esc(d.decisao)} na v${esc(d.versao)}). Confira de novo.</div>`
    : '<div class="alerta ATENCAO">🕓 Aguardando o seu OK. Sem OK, esta PD NÃO vai para a planilha.</div>';
  return `<div class="decisao">${sit}
    <button class="bt prim grande" id="btAprovar" ${bloq ? 'disabled' : ''}>✅ Conferido – pode subir para a planilha</button>
    ${bloq ? '<p class="mini">Com ⛔ (ou código que não confere) não dá para aprovar: devolva ao apontador.</p>' : ''}
    <label class="campo" for="inMotivo" style="margin-top:10px">Motivo da devolução (o apontador vê no celular)</label>
    <textarea id="inMotivo" rows="3" maxlength="500" placeholder="Ex.: efetivo com 2 pessoas a mais; atividade da frente X não foi feita"></textarea>
    <button class="bt grande" id="btDevolver" style="margin-top:6px">↩ Devolver ao apontador</button></div>`;
}
function ligarDecisao(p) {
  const ap = $('#btAprovar'), dv = $('#btDevolver');
  if (ap) ap.onclick = () => decidir(p, 'APROVADA', '');
  if (dv) dv.onclick = () => {
    const m = ($('#inMotivo').value || '').trim();
    if (m.length < 5) { aviso('Escreva o motivo da devolução (o apontador vai ler).', 3500); $('#inMotivo').focus(); return; }
    decidir(p, 'DEVOLVIDA', m);
  };
}
async function decidir(p, decisao, motivo) {
  if (!Nuvem.sessao()) { aviso('A entrada de hoje venceu: entre de novo com o Google', 4000); return; }
  if (decisao === 'APROVADA' && !confirm(`Confirmar: a PD de ${p.encarregado} (${br(p.data)}, v${p.versao}) está conferida e pode ir para a planilha?`)) return;
  document.querySelectorAll('#btAprovar,#btDevolver').forEach(b => { b.disabled = true; });
  try {
    const j = await Nuvem.chamar('conferir', { sessao: Nuvem.sessao(), data: p.data, encarregado: p.encarregado,
      versao: p.versao, codigo: p.codigo, decisao, motivo });
    E.confDec.set(chave(p.data, p.encarregado), j.conferencia);
    await registrar('conferir', { ...refPD(p), detalhe: decisao + (motivo ? ': ' + motivo : '') });
    aviso(decisao === 'APROVADA' ? '✅ Conferida: liberada para a planilha' : '↩ Devolvida: o apontador vê o motivo no celular', 3500);
  } catch (e) { aviso('Não gravou a decisão: ' + emPortugues(e, 'tente de novo'), 5000); }
  desenhar();
}

/* ------------------------------------------------------------------ listas.json */
async function atualizarListas() {
  if (!Nuvem.ligada() || !Nuvem.sessao()) { $('#arqListas').click(); return; }
  try { aviso('Buscando listas na nuvem…'); aviso(await Nuvem.baixarListas() ? 'Listas atualizadas pela nuvem' : 'As listas já são as mais novas', 3000); desenhar(); }
  catch (e) { aviso('Não atualizou: ' + emPortugues(e, 'tente de novo'), 4000); }
}
$('#arqConf').onchange = async e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) await lerArquivosConferencia(fs); };
$('#arqListas').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const L = JSON.parse(await f.text());
    if (L.formato !== 'PD-BLBW-LISTAS') throw erroNosso('não é o listas.json do Parte Diária');
    await BD.gravar('cfg', L, 'listas'); E.listas = L; montarCadastro();
    await registrar('listas', { detalhe: 'listas de ' + (L.gerado_em || '') });
    aviso(`Listas atualizadas: ${L.pessoas.length} pessoas, ${L.encarregados.length} encarregados`, 3500);
    if (E.google && situacaoEmail(E.google.email).st === 'ok') return entrarComo(situacaoEmail(E.google.email).u, { metodo: 'google', google_sub: E.google.sub });
    ir('inicio');
  } catch (err) { aviso('Arquivo inválido: ' + emPortugues(err, 'não é o listas.json gerado no PC.'), 4000); }
};

/* ------------------------------------------------------------------ configurações */
function telaConfig() {
  $('#titulo').textContent = 'Configurações'; $('#subtitulo').textContent = '';
  const exportadas = E.pds.filter(p => p.status === 'salva' && p.exportado_em);
  $('#tela').innerHTML = `
    ${E.usuario ? `<div class="card"><p>Entrou como <b>${esc(E.usuario.nome)}</b> (${esc(E.usuario.perfil)})${E.usuario.email ? " · " + esc(E.usuario.email) : ""}${E.usuario.metodo === "google" ? " · pelo Google" : ""}</p><button class="bt" id="btSair">Sair (trocar de usuário)</button></div>` : ''}
    <div class="card"><label class="campo" for="inAp">Nome deste aparelho (vai no nome do arquivo)</label>
      <input type="text" id="inAp" value="${esc(E.aparelho)}" placeholder="ex.: CELULAR-OBRA-1"></div>
    <div class="card"><h3>Dados guardados no aparelho</h3>
      <p class="mini">${E.pds.length} PD(s) no total · ${exportadas.length} já exportadas.</p>
      <label class="campo">Limpar PDs exportadas com data até</label>
      <input type="date" id="inLimpar" value="">
      <button class="bt" id="btLimpar" style="margin-top:8px">Limpar exportadas</button>
      <p class="mini">Só apague depois de conferir que o arquivo chegou ao PC. A última PD de cada encarregado fica guardada.</p></div>
    <div class="card"><button class="bt grande" id="btListas2">Atualizar listas</button></div>
    <div class="card"><h3>Privacidade (LGPD)</h3>
      <p class="mini">Este aparelho guarda nomes e matrículas da obra só para lançar a PD. PDs exportadas são apagadas
        sozinhas ${DIAS_GUARDA} dias depois (com as fotos); listas com mais de ${DIAS_GUARDA} dias também. Mantenha o celular com bloqueio de tela.</p>
      <p class="mini">Registro de uso: entradas, PDs salvas, impressões, RDOs, fotos e exportações deste aparelho vão no arquivo do dia
        para o administrativo (<span id="nLog">…</span>).</p>
      <button class="bt" id="btApagarTudo">Apagar TODOS os dados deste aparelho</button>
      <p class="mini">Use ao devolver ou trocar o celular. Em caso de perda ou roubo, avise a TI e o Planejamento na hora.</p></div>
    <div class="versao">PD BLBW Terceirizados · versão ${VERSAO}</div>`;
  const sair = $('#btSair'); if (sair) sair.onclick = async () => { await registrar('logout'); E.usuario = null; E.google = null; E.conf.clear(); E.confNuvem.clear(); E.confDias = null; await BD.apagar('cfg', 'usuario'); ir('login'); };
  $('#inAp').onchange = async e => { E.aparelho = e.target.value.trim(); await BD.gravar('cfg', E.aparelho, 'aparelho'); aviso('Nome do aparelho salvo'); };
  $('#btListas2').onclick = atualizarListas;
  BD.todos('log').then(rs => { const el = $('#nLog'); if (el) el.textContent = `${rs.filter(r => !r.exportado_em).length} evento(s) esperando a próxima exportação`; });
  $('#btApagarTudo').onclick = async () => {
    const pend = E.pds.filter(p => p.status === 'salva' && !p.exportado_em).length + E.pds.filter(p => p.status !== 'salva').length;
    if (!confirm(`Apagar TODAS as PDs, fotos, registro, listas e o usuário deste aparelho?${pend ? `\n\nATENÇÃO: ${pend} PD(s) ainda não exportadas serão perdidas.` : ''}`)) return;
    if (pend && !confirm('Confirma mesmo? Isso não tem volta.')) return;
    for (const p of E.pds) await BD.apagar('pds', p.id);
    for (const f of (await BD.todos('fotos')) || []) await BD.apagar('fotos', f.id);
    for (const r of (await BD.todos('log')) || []) await BD.apagar('log', r.id);
    for (const k of ['listas', 'usuario', 'aparelho', 'pedido_acesso']) await BD.apagar('cfg', k);
    E.pds = []; E.listas = null; E.usuario = null; E.aparelho = ''; montarCadastro();
    aviso('Dados apagados deste aparelho'); ir('semlistas');
  };
  $('#btLimpar').onclick = async () => {
    const ate = $('#inLimpar').value; if (!ate) { aviso('Escolha a data'); return; }
    const ultima = {};
    E.pds.filter(p => p.status === 'salva').forEach(p => { const k = norm(p.encarregado); if (!ultima[k] || p.data > ultima[k]) ultima[k] = p.data; });
    const apagar = exportadas.filter(p => p.data <= ate && ultima[norm(p.encarregado)] !== p.data);
    if (!apagar.length) { aviso('Nada para limpar'); return; }
    if (!confirm(`Apagar ${apagar.length} PD(s) exportadas até ${br(ate)} deste aparelho?`)) return;
    for (const p of apagar) { await BD.apagar('pds', p.id); for (const f of await BD.porIndice('fotos', 'pd', p.id)) await BD.apagar('fotos', f.id); }
    await registrar('limpar', { detalhe: `${apagar.length} PD(s) exportadas até ${ate}` });
    E.pds = await BD.todos('pds'); aviso(`${apagar.length} PD(s) apagadas`); desenhar();
  };
}

/* ------------------------------------------------------------------ início do app */
$('#btVoltar').onclick = () => {
  if (E.tela === 'pd') salvarRascunho();
  if ((E.tela === 'impressao' || E.tela === 'rdo') && E.voltarPara === 'pd') { ir('pd'); return; }
  if (E.tela === 'verificar') history.replaceState(null, '', location.pathname);
  ir('inicio');
};
$('#btMenu').onclick = () => { if (E.tela === 'pd') salvarRascunho(); ir('config'); };

(async () => {
  try { await BD.abrir(); await carregar(); }
  catch (e) { $('#tela').innerHTML = `<div class="card">Não consegui abrir o armazenamento do aparelho. Feche o app e abra de novo; se continuar, avise o Planejamento.</div>`; return; }
  if (navigator.storage?.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
  ir(location.hash.includes('verificar=') ? 'verificar' : 'inicio');
  Nuvem.sincronizar();
})();
