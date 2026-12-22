/* EQUIPAMENTOS 1312 – apontamento diário de equipamentos (celular do apontador).
   Fase 1: lista "Hoje" com pré-preenchimento e "Repetir ontem", apontamento (situação, tempos, parada, motivo, foto),
   diagnóstico na hora de gravar, fila sem internet e "Desfazer" por 10 s.
   Grava na planilha Google pela nuvem própria (Apps Script). Nada da obra fica no GitHub. */
'use strict';

const VERSAO = '1.4.0';
const DATA_VERSAO = '22/12/2026';
const JORNADA = { inicio: '07:00', termino: '16:24', almoco: 60 };   // padrão combinado (07:00 às 16:24) – almoço [a confirmar]
const MEIO = { inicio: '07:00', termino: '11:00', almoco: 0 };
const MOTIVO_QUEBRA = 'MANUTENÇÃO / QUEBRA';
const SIT = [['TRABALHOU', 'Trabalhou'], ['TRABALHOU COM PARADA', 'Trabalhou com parada'], ['PARADO', 'Parado o dia todo'], ['AUSENTE', 'Ausente (não veio)']];
const DIAS_ATRAS_AVISO = 3, HORAS_AVISO = 12, ESPERA_ENVIO = 10000;
/* 1.2.0 (22/12/2026): parte diária (SIM/NÃO; a HBSP entrega a cada 15 dias) e combustível por equipamento (opcional). A nuvem manda a lista. */
const CFG_PADRAO = { parte_quinzenal: ['HBSP'], dias_parte_quinzenal: 15, tipos_comb: ['DIESEL S10', 'GASOLINA', 'ARLA 32'],
  motivos_comb: ['NÃO PRECISOU (TANQUE OK)', 'EQUIPAMENTO PARADO / AUSENTE', 'ELÉTRICO / NÃO USA COMBUSTÍVEL', 'ABASTECIDO PELA LOCADORA', 'FALTOU COMBUSTÍVEL NA OBRA', 'OUTRO'] };
const MAX_ITENS_COMB = 3;
const cfg = () => (E.dados && E.dados.cfg) || CFG_PADRAO;
const ehQuinzenal = eq => !!(eq && (eq.parte_quinzenal || cfg().parte_quinzenal.includes(String(eq.empresa || '').toUpperCase().trim())));
const combVazio = () => ({ abasteceu: '', itens: [], motivo: '' });
const numBR = v => +String(v == null ? '' : v).replace(',', '.');
const fmtL = l => (Math.round(l * 10) / 10).toLocaleString('pt-BR') + ' L';

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const hojeISO = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const br = iso => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '';
const diasEntre = (a, b) => Math.round((new Date(b + 'T12:00') - new Date(a + 'T12:00')) / 86400000);
const min = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : NaN; };
const horas = (ini, fim, almoco) => { const a = min(ini), b = min(fim); if (isNaN(a) || isNaN(b) || a === b) return 0;
  return Math.max((b > a ? b - a : b + 1440 - a) - (+almoco || 0), 0) / 60; };
const fmtH = h => (Math.round(h * 100) / 100).toFixed(2).replace('.', ',') + ' h';
const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);

/* ------------------------------------------------------------------ guarda no aparelho (IndexedDB) */
const BD = {
  db: null,
  abrir() { return this.db ? Promise.resolve(this.db) : new Promise((ok, falha) => {
    const r = indexedDB.open('equip1312', 2);   // v2 (1.3.0): fila própria do abastecimento
    r.onupgradeneeded = () => { ['cfg', 'fila', 'dados', 'filaab'].forEach(n => { if (!r.result.objectStoreNames.contains(n)) r.result.createObjectStore(n); }); };
    r.onsuccess = () => { this.db = r.result; ok(this.db); }; r.onerror = () => falha(r.error); }); },
  async op(loja, modo, f) { const db = await this.abrir(); return new Promise((ok, falha) => {
    const t = db.transaction(loja, modo), s = t.objectStore(loja), q = f(s); t.oncomplete = () => ok(q && q.result); t.onerror = () => falha(t.error); }); },
  ler: (l, k) => BD.op(l, 'readonly', s => s.get(k)),
  gravar: (l, v, k) => BD.op(l, 'readwrite', s => s.put(v, k)),
  apagar: (l, k) => BD.op(l, 'readwrite', s => s.delete(k)),
  todos: l => BD.op(l, 'readonly', s => s.getAll()),
};

/* ------------------------------------------------------------------ estado */
const E = { tela: 'login', usuario: null, google: null, data: hojeISO(), dados: null, fila: [], filaAb: [], ab: null, buscaAb: '', conferente: '', ap: null, filtro: { busca: '', enc: '', fr: '' },
  ordem: 'frente', buscando: false, erroNuvem: '', enviando: false, aparelho: '', tEnvio: null };

function aviso(t, ms = 2500) { const a = $('#aviso'); a.textContent = t; a.hidden = false; clearTimeout(aviso.t); aviso.t = setTimeout(() => { a.hidden = true; }, ms); }
function ir(t) { E.tela = t; desenhar(); window.scrollTo(0, 0); }

/* ------------------------------------------------------------------ nuvem */
async function nuvem(acao, dados = {}, espera = 60000) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), espera);
  let r;
  try {
    r = await fetch(CONFIG.nuvem_url, { method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: ctl.signal,
      headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ acao, aparelho: E.aparelho, versao_app: VERSAO, ...dados }) });
  } catch (e) { throw new Error(navigator.onLine === false ? 'sem internet' : 'a nuvem não respondeu (internet fraca?)'); }
  finally { clearTimeout(t); }
  let j; try { j = await r.json(); } catch (e) { throw new Error('resposta estranha da nuvem – confira o config.js'); }
  if (!j.ok) {
    if (j.codigo === 'sessao' && E.usuario) { E.usuario.sessao = ''; await BD.gravar('cfg', E.usuario, 'usuario'); }
    throw Object.assign(new Error(j.erro || 'a nuvem recusou'), { codigo: j.codigo || '' });
  }
  return j;
}
const sessao = () => (E.usuario && E.usuario.sessao && E.usuario.expira > Date.now()) ? E.usuario.sessao : '';

async function buscarDados(mostrar) {
  if (!sessao() || E.buscando) return;
  E.buscando = true; if (['hoje', 'abast'].includes(E.tela)) desenhar();
  try {
    const j = await nuvem('dados', { sessao: sessao(), data: E.data }, 90000);
    E.dados = { data: j.data, equipamentos: j.equipamentos, galao: j.galao || null, listas: j.listas, motivos: j.motivos, cfg: j.cfg || CFG_PADRAO, lido_em: Date.now() };
    await BD.gravar('dados', E.dados, E.data);
    E.erroNuvem = '';
    if (mostrar) aviso('Lista atualizada da planilha', 2000);
  } catch (e) { E.erroNuvem = e.message; if (mostrar) aviso('Não leu a planilha: ' + e.message, 4000); }
  finally { E.buscando = false; if (['hoje', 'inicio', 'abast'].includes(E.tela)) desenhar(); }
}

/* fila: o apontamento fica guardado no celular e sobe quando houver internet (10 s depois, para dar tempo do Desfazer) */
function agendarEnvio(ms = ESPERA_ENVIO) { clearTimeout(E.tEnvio); E.tEnvio = setTimeout(enviarFila, ms); }
async function enviarFila() {
  if (E.enviando || !sessao() || navigator.onLine === false) return;
  const prontos = E.fila.filter(r => !r.erro || r.tentar), prontosAb = E.filaAb.filter(r => !r.erro || r.tentar);
  if (!prontos.length && !prontosAb.length) return;
  E.enviando = true; redesenharFaixa();
  try {
    for (let i = 0; i < prontosAb.length; i += 10) {
      const lote = prontosAb.slice(i, i + 10);
      const j = await nuvem('abastecer', { sessao: sessao(), registros: lote.map(r => ({ ...r, erro: undefined, tentar: undefined })) }, 120000);
      for (const res of j.resultados || []) {
        const r = E.filaAb.find(x => x.rid === res.rid); if (!r) continue;
        if (res.ok) { E.filaAb = E.filaAb.filter(x => x.rid !== r.rid); await BD.apagar('filaab', r.rid); marcarAbastecido(r, res); }
        else { r.erro = res.erro || 'não gravou'; r.conflito = !!res.conflito; r.tentar = false; await BD.gravar('filaab', r, r.rid); }
      }
    }
    for (let i = 0; i < prontos.length; i += 10) {
      const lote = prontos.slice(i, i + 10);
      const j = await nuvem('gravar', { sessao: sessao(), registros: lote.map(r => ({ ...r, erro: undefined, tentar: undefined })) }, 120000);
      for (const res of j.resultados || []) {
        const r = E.fila.find(x => x.rid === res.rid); if (!r) continue;
        if (res.ok) { E.fila = E.fila.filter(x => x.rid !== r.rid); await BD.apagar('fila', r.rid); marcarGravado(r, res); }
        else { r.erro = res.erro || 'não gravou'; r.conflito = !!res.conflito; r.tentar = false; await BD.gravar('fila', r, r.rid); }
      }
    }
    E.erroNuvem = '';
    const n = E.fila.filter(r => r.erro).length + E.filaAb.filter(r => r.erro).length;
    if (n) aviso(`${n} lançamento(s) não gravaram: veja na lista (vermelho).`, 5000);
  } catch (e) { E.erroNuvem = e.message; }
  finally { E.enviando = false; if (['hoje', 'inicio', 'abast'].includes(E.tela)) desenhar(); else redesenharFaixa(); }
}
function marcarGravado(r, res) {
  if (!E.dados || E.dados.data !== r.data) return;
  const eq = E.dados.equipamentos.find(x => x.id === r.id); if (!eq) return;
  eq.hoje = { linha: res.linha, encarregado: ['AUSENTE'].includes(r.situacao) || (r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA) ? '' : r.encarregado,
    frente: ['AUSENTE'].includes(r.situacao) || (r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA) ? '' : r.frente,
    observacao: r.observacao, apontador: E.usuario.nome, situacao: r.situacao, inicio: r.inicio, termino: r.termino, almoco: r.almoco,
    parada_inicio: r.parada_inicio, parada_termino: r.parada_termino, motivo: r.motivo, foto: r.foto ? 'enviada' : (eq.hoje?.foto || ''),
    horimetro: r.horimetro, rid: r.rid, apontada: true, avisos: r.uso?.avisos || '',
    operador1: r.operador1 || '', horas_op1: r.horas_op1, operador2: r.operador2 || '', horas_op2: r.horas_op2,
    parte: r.parte || '', combustivel: r.combustivel && r.combustivel.abasteceu ? r.combustivel : null };
  if (r.parte === 'SIM' && (!eq.ultima_parte || r.data > eq.ultima_parte)) eq.ultima_parte = r.data;
  BD.gravar('dados', E.dados, E.dados.data);
}

/* ------------------------------------------------------------------ desenho */
function desenhar() {
  if (E.tela !== 'login' && !sessaoLocalValida()) E.tela = 'login';
  if (soAbast() && ['inicio', 'hoje', 'apontar', 'todos', 'relatorio'].includes(E.tela)) E.tela = 'abast';
  $('#btVoltar').hidden = !VOLTA[E.tela] || (soAbast() && E.tela === 'abast');
  document.body.classList.toggle('modo-rel', E.tela === 'relatorio');
  document.body.classList.toggle('modo-folha', E.tela === 'folha');
  ({ login: telaLogin, inicio: telaInicio, hoje: telaHoje, apontar: telaApontar, config: telaConfig, todos: telaRepetirTodos, relatorio: telaRelatorio,
    abast: telaAbast, abastecer: telaAbastecer, folha: telaFolha })[E.tela]();
}
const sessaoLocalValida = () => !!(E.usuario && E.usuario.expira > Date.now());
const soAbast = () => E.usuario?.perfil === 'ABASTECEDOR';   // 1.4.0: quem só mexe com combustível
const VOLTA = { hoje: 'inicio', apontar: 'hoje', todos: 'hoje', config: 'inicio', relatorio: 'inicio', abast: 'inicio', abastecer: 'abast', folha: 'abast' };
$('#btVoltar').onclick = () => {
  if (E.tela === 'apontar' && E.ap && E.ap.mudou && !confirm('Sair sem gravar este apontamento?')) return;
  if (E.tela === 'abastecer' && E.ab && E.ab.mudou && !confirm('Sair sem gravar este abastecimento?')) return;
  ir(E.tela === 'config' && soAbast() ? 'abast' : (VOLTA[E.tela] || 'inicio')); };
$('#btMenu').onclick = () => { if (sessaoLocalValida()) ir('config'); };

function redesenharFaixa() { const el = $('#faixa'); if (el) el.outerHTML = faixaHtml(); }
function faixaHtml() {
  const nf = E.fila.length + E.filaAb.length, ne = E.fila.filter(r => r.erro).length + E.filaAb.filter(r => r.erro).length;
  let cls = 'OK', t = '☁ Tudo gravado na planilha.';
  if (E.enviando) { cls = 'ATENCAO'; t = '☁ Gravando na planilha…'; }
  else if (ne) { cls = 'BLOQUEIA'; t = `⛔ ${ne} lançamento(s) com erro: toque no cartão vermelho para corrigir.`; }
  else if (nf) { cls = 'ATENCAO'; t = `☁ ${nf} na fila${E.erroNuvem ? ' (' + esc(E.erroNuvem) + ')' : ''}. Sobe sozinho quando houver internet.`; }
  else if (E.erroNuvem) { cls = 'ATENCAO'; t = '☁ ' + esc(E.erroNuvem); }
  return `<div class="alerta ${cls}" id="faixa">${t}</div>`;
}

/* ------------------------------------------------------------------ login */
function telaLogin() {
  $('#titulo').textContent = 'Equipamentos 1312'; $('#subtitulo').textContent = 'Entrar';
  const g = E.google;
  let corpo;
  if (g && g.situacao === 'novo') {
    corpo = `<div class="alerta ATENCAO"><b>${esc(g.email)}</b> ainda não tem acesso.</div>
      <label class="campo" for="inNome">Seu nome (igual à lista de APONTADORES)</label><input type="text" id="inNome" value="${esc(g.nome || '')}">
      <label class="campo" for="inObs">Observação (opcional)</label><input type="text" id="inObs" maxlength="200">
      <button class="bt prim grande" id="btPedir" style="margin-top:10px">Pedir acesso</button>
      <p class="mini">Quem autoriza: ${esc(CONFIG.contato_admin)}.</p><button class="bt" id="btOutra">Entrar com outra conta</button>`;
  } else if (g && g.situacao === 'pedido') {
    corpo = `<div class="alerta OK">Pedido de ${esc(g.email)} enviado${g.quando ? ' em ' + esc(g.quando) : ''}. Aguarde o administrador liberar e entre de novo.</div>
      <button class="bt grande" id="btOutra">Já fui liberado: entrar</button>`;
  } else if (g && g.situacao === 'recusado') {
    corpo = `<div class="alerta BLOQUEIA">${esc(g.email)}: acesso não liberado${g.motivo ? ' (' + esc(g.motivo) + ')' : ''}. Fale com ${esc(CONFIG.contato_admin)}.</div>
      <button class="bt prim" id="btDeNovo">Já liberaram: tentar de novo</button>
      <button class="bt" id="btOutra" style="margin-top:8px">Entrar com outra conta</button>`;
  } else {
    corpo = `<p>Entre com a <b>conta Google deste celular</b>.</p><div id="gBotao" class="g-botao"><span class="muted">Carregando o botão do Google…</span></div>
      <p class="mini">A entrada vale até o fim do dia. Depois o app funciona mesmo com sinal fraco: o apontamento fica guardado e sobe sozinho.</p>`;
  }
  $('#tela').innerHTML = `<div class="card">${corpo}</div><div class="versao">v${VERSAO} – ${DATA_VERSAO}</div>`;
  const on = (id, f) => { const el = $('#' + id); if (el) el.onclick = f; };
  on('btOutra', () => { E.google = null; try { google.accounts.id.disableAutoSelect(); } catch (e) { /* sem GSI */ } desenhar(); });
  on('btDeNovo', () => respostaGoogle({ credential: E.google.token }));
  on('btPedir', async () => {
    try { const j = await nuvem('pedido', { id_token: E.google.token, nome: $('#inNome').value, observacao: $('#inObs').value });
      E.google.situacao = j.situacao === 'ja' ? 'novo' : 'pedido'; aviso('Pedido enviado ao administrador', 3000); desenhar(); }
    catch (e) { aviso('Não enviou: ' + e.message, 4000); }
  });
  if (!$('#gBotao')) return;
  carregarGSI().then(() => {
    const el = $('#gBotao'); if (!el) return;
    google.accounts.id.initialize({ client_id: CONFIG.google_client_id, callback: respostaGoogle, auto_select: false, ux_mode: 'popup', use_fedcm_for_prompt: true });
    el.innerHTML = '';
    google.accounts.id.renderButton(el, { theme: 'filled_blue', size: 'large', text: 'signin_with', shape: 'pill', locale: 'pt-BR', width: 280 });
  }).catch(() => { const el = $('#gBotao'); if (el) el.innerHTML = '<div class="alerta ATENCAO">Sem internet: para entrar com o Google é preciso internet só agora.</div>'; });
}
function carregarGSI() {
  if (window.google && google.accounts) return Promise.resolve();
  return new Promise((ok, falha) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true;
    s.onload = ok; s.onerror = falha; document.head.appendChild(s); });
}
async function respostaGoogle(resp) {
  try {
    aviso('Conferindo o acesso…', 8000);
    const j = await nuvem('entrar', { id_token: resp.credential });
    if (j.situacao === 'ok') {
      E.usuario = { ...j.usuario, sessao: j.sessao, expira: j.expira };
      await BD.gravar('cfg', E.usuario, 'usuario'); E.google = null;
      aviso('Bem-vindo, ' + E.usuario.nome, 2000); ir(soAbast() ? 'abast' : 'inicio'); buscarDados(); enviarFila(); return;
    }
    let email = ''; try { email = JSON.parse(atob(resp.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email; } catch (e) { /* sem e-mail */ }
    E.google = { situacao: j.situacao, email, token: resp.credential, quando: j.quando, motivo: j.motivo, nome: '' };
    desenhar();
  } catch (e) { aviso('Entrada não concluída: ' + e.message, 5000); }
}

/* ------------------------------------------------------------------ tela HOJE */
function estadoEq(eq) {
  const f = E.fila.find(r => r.data === E.data && r.id === eq.id);
  if (f) return f.erro ? ['erro', '⛔ ' + f.erro] : ['fila', '☁ na fila'];
  const h = eq.hoje;
  if (h && h.apontada) return h.avisos ? ['aviso', '✓ apontado com aviso'] : ['ok', '✓ apontado' + (h.apontador ? ' por ' + h.apontador : '')];
  return ['', 'falta apontar'];
}
const opPadrao = eq => (eq.ultimo && eq.ultimo.operador1) || eq.operador || '';
function podeRepetir(eq) { const u = eq.ultimo; return !!(u && u.encarregado && u.frente && opPadrao(eq) && (!u.situacao || u.situacao.startsWith('TRABALHOU'))); }

function telaHoje() {
  $('#titulo').textContent = 'Equipamentos – ' + br(E.data); $('#subtitulo').textContent = (E.usuario?.nome || '') + ' · v' + VERSAO;
  const d = E.dados && E.dados.data === E.data ? E.dados : null;
  if (!d) {
    $('#tela').innerHTML = `<div class="card"><label class="campo" for="inData">Dia</label><input type="date" id="inData" value="${E.data}" max="${hojeISO()}">
      <p>${E.buscando ? 'Lendo a planilha…' : (E.erroNuvem ? '<b>Não leu a planilha:</b> ' + esc(E.erroNuvem) : 'Sem dados deste dia no celular.')}</p>
      <button class="bt prim grande" id="btLer">Ler a planilha</button></div>${faixaHtml()}`;
    $('#inData').onchange = trocarDia; $('#btLer').onclick = () => buscarDados(true);
    return;
  }
  const eqs = d.equipamentos.slice();
  const st = new Map(eqs.map(e => [e.id, estadoEq(e)]));
  const apont = eqs.filter(e => ['ok', 'aviso', 'fila'].includes(st.get(e.id)[0])).length;
  const encs = [...new Set(eqs.map(e => (e.hoje?.encarregado) || e.ultimo?.encarregado).filter(Boolean))].sort();
  const frs = [...new Set(eqs.map(e => (e.hoje?.frente) || e.ultimo?.frente).filter(Boolean))].sort();
  const F = E.filtro, b = norm(F.busca);
  const ondeE = e => (e.hoje?.encarregado) || e.ultimo?.encarregado || '', ondeF = e => (e.hoje?.frente) || e.ultimo?.frente || '';
  let lista = eqs.filter(e => (!F.enc || ondeE(e) === F.enc) && (!F.fr || ondeF(e) === F.fr)
    && (!b || norm([e.id, e.maquina, e.empresa, e.modelo, e.placa, e.operador, ondeE(e), ondeF(e)].join(' ')).includes(b)));
  const chaveOrd = e => E.ordem === 'enc' ? ondeE(e) : E.ordem === 'id' ? e.id : ondeF(e);
  lista.sort((a, c) => (st.get(a.id)[0] ? 1 : 0) - (st.get(c.id)[0] ? 1 : 0) || chaveOrd(a).localeCompare(chaveOrd(c)) || a.id.localeCompare(c.id, 'pt', { numeric: true }));
  const pendRep = eqs.filter(e => !st.get(e.id)[0] && podeRepetir(e)).length;
  $('#tela').innerHTML = `
    <div class="card">
      <div class="linha"><input type="date" id="inData" value="${E.data}" max="${hojeISO()}"><button class="bt" id="btLer">${E.buscando ? 'Lendo…' : '↻ Ler planilha'}</button></div>
      <div class="placar">Apontados ${apont} de ${eqs.length} · faltam ${eqs.length - apont}<small>${eqs.length} equipamento(s) ativo(s) na FROTA em ${br(E.data)}</small></div>
      <div class="barra"><div style="width:${eqs.length ? Math.round(apont / eqs.length * 100) : 0}%"></div></div>
      ${pendRep ? `<button class="bt grande" id="btTodos">↺ Repetir ontem para todos os não apontados (${pendRep})</button>` : ''}
      ${E.usuario?.perfil === 'ADMIN' ? `<button class="bt grande" id="btRel" style="margin-top:8px">📄 Relatório (semana / quinzena) – PDF</button>` : ''}
    </div>
    ${faixaHtml()}
    <div class="card">
      <input type="search" id="inBusca" placeholder="Procurar (ID, máquina, placa, operador…)" value="${esc(F.busca)}">
      <div class="filtros" style="margin-top:6px">
        <select id="selEnc"><option value="">Encarregado: todos</option>${encs.map(x => `<option ${x === F.enc ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
        <select id="selFr"><option value="">Frente: todas</option>${frs.map(x => `<option ${x === F.fr ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select>
      </div>
      <div class="filtros" style="margin-top:6px"><select id="selOrd">
        ${[['frente', 'Ordem: por frente'], ['enc', 'Ordem: por encarregado'], ['id', 'Ordem: por ID']].map(([v, t]) => `<option value="${v}" ${E.ordem === v ? 'selected' : ''}>${t}</option>`).join('')}
      </select></div>
    </div>
    <div id="lista">${lista.map(e => cartao(e, st.get(e.id))).join('') || '<div class="card vazio">Nenhum equipamento com esse filtro.</div>'}</div>
    <div class="versao">v${VERSAO} – ${DATA_VERSAO}${d.lido_em ? ' · planilha lida às ' + new Date(d.lido_em).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''}</div>`;
  $('#inData').onchange = trocarDia;
  $('#btLer').onclick = () => buscarDados(true);
  const bt = $('#btTodos'); if (bt) bt.onclick = () => { E.repIds = null; E.repParte = ''; ir('todos'); };
  const brl = $('#btRel'); if (brl) brl.onclick = () => ir('relatorio');
  $('#inBusca').oninput = ev => { E.filtro.busca = ev.target.value; const p = ev.target.selectionStart; telaHoje(); const i = $('#inBusca'); i.focus(); i.setSelectionRange(p, p); };
  $('#selEnc').onchange = ev => { E.filtro.enc = ev.target.value; telaHoje(); };
  $('#selFr').onchange = ev => { E.filtro.fr = ev.target.value; telaHoje(); };
  $('#selOrd').onchange = ev => { E.ordem = ev.target.value; BD.gravar('cfg', E.ordem, 'ordem'); telaHoje(); };
  document.querySelectorAll('[data-abrir]').forEach(el => el.onclick = () => abrir(el.dataset.abrir));
  document.querySelectorAll('[data-rep]').forEach(el => el.onclick = ev => { ev.stopPropagation(); E.repIds = [el.dataset.rep]; E.repParte = ''; ir('todos'); });
}
function cartao(e, [cls, txt]) {
  const u = e.ultimo, h = e.hoje && e.hoje.apontada ? e.hoje : null;
  const onde = h ? `Hoje: ${esc(h.encarregado || '—')} · ${esc(h.frente || h.observacao || '—')}`
    : u ? `Último (${br(u.data)}): ${esc(u.encarregado || '—')} · ${esc(u.frente || u.observacao || '—')}` : 'Sem apontamento anterior';
  return `<div class="eq ${cls}" data-abrir="${esc(e.id)}"><div class="corpo">
      <div class="t">${esc(e.id)} · ${esc(e.maquina)}</div>
      <div class="s">${esc(e.empresa)} · ${esc(e.modelo || '—')} · placa ${esc(e.placa || '—')} · op. ${esc(e.operador || '—')}</div>
      <div class="s">${onde}</div><div class="s"><b>${esc(txt)}</b>${selos(e)}</div></div>
    <div class="acoes">${!cls && podeRepetir(e) ? `<button class="bt peq" data-rep="${esc(e.id)}">↺ Repetir ontem</button>` : ''}</div></div>`;
}
function selos(e) {
  const f = E.fila.find(r => r.data === E.data && r.id === e.id), h = f || (e.hoje && e.hoje.apontada ? e.hoje : null);
  if (!h) return '';
  const out = [];
  if (h.situacao !== 'AUSENTE') {
    if (h.parte === 'SIM') out.push('<span class="selo s-ok">📄 parte ✓</span>');
    else if (h.parte === 'NÃO') out.push('<span class="selo s-erro">📄 sem parte</span>');
    else if (!ehQuinzenal(e)) out.push('<span class="selo s-aviso">📄 parte ?</span>');
  }
  const c = combDe(e);
  if (c && c.abasteceu === 'SIM') out.push(`<span class="selo s-comb">⛽ ${fmtL(c.itens.reduce((a, x) => a + (numBR(x.litros) || 0), 0))}</span>`);
  else if (c && c.abasteceu === 'NÃO') out.push('<span class="selo">⛽ não abasteceu</span>');
  return out.length ? ' ' + out.join(' ') : '';
}
async function trocarDia(ev) {
  const v = ev.target.value || hojeISO();
  if (v > hojeISO()) { aviso('Data futura: não pode apontar.', 3000); ev.target.value = E.data; return; }
  E.data = v; E.dados = (await BD.ler('dados', v)) || null; desenhar(); buscarDados();
}

/* ------------------------------------------------------------------ Repetir ontem */
function registroRepetir(e, parte) {
  const u = e.ultimo;
  return { rid: uid(), data: E.data, id: e.id, situacao: 'TRABALHOU', encarregado: u.encarregado, frente: u.frente,
    inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco, parada_inicio: '', parada_termino: '', motivo: '',
    observacao: '', horimetro: '', operador1: opPadrao(e), horas_op1: horas(JORNADA.inicio, JORNADA.termino, JORNADA.almoco), operador2: '', horas_op2: '',
    parte: ehQuinzenal(e) ? '' : (parte || ''), combustivel: combVazio(),
    versao_app: VERSAO, substituir: false, uso: { segundos: 1, mudados: 0, repetir: true, avisos: '' } };
}
async function repetirOntem(ids, parte) {
  const d = E.dados; if (!d) return;
  const alvo = ids.map(id => d.equipamentos.find(e => e.id === id)).filter(e => e && podeRepetir(e) && !estadoEq(e)[0]);
  const bloqueio = diagnosticoData();
  if (bloqueio) { aviso(bloqueio, 4000); return; }
  if (diasEntre(E.data, hojeISO()) > DIAS_ATRAS_AVISO) { aviso(`Mais de ${DIAS_ATRAS_AVISO} dias para trás: abra o cartão e escreva o motivo na observação.`, 5000); return; }
  const regs = alvo.map(e => registroRepetir(e, parte));
  for (const r of regs) { E.fila.push(r); await BD.gravar('fila', r, r.rid); }
  mostrarDesfazer(regs, `${regs.length} apontamento(s) repetido(s)`);
  ir('hoje'); agendarEnvio();
}
function telaRepetirTodos() {
  $('#titulo').textContent = E.repIds && E.repIds.length === 1 ? 'Repetir ontem – ' + E.repIds[0] : 'Repetir ontem – todos'; $('#subtitulo').textContent = br(E.data);
  const alvo = (E.dados?.equipamentos || []).filter(e => !estadoEq(e)[0] && podeRepetir(e) && (!E.repIds || E.repIds.includes(e.id)));
  const precisaParte = alvo.some(e => !ehQuinzenal(e));
  $('#tela').innerHTML = `<div class="card"><p>Vai gravar <b>${alvo.length}</b> equipamento(s) como <b>TRABALHOU</b>, ${JORNADA.inicio}–${JORNADA.termino}
      (almoço ${JORNADA.almoco} min), no mesmo encarregado e frente do último apontamento:</p>
    <ul class="lista-enc">${alvo.map(e => `<li><div class="nome">${esc(e.id)} · ${esc(e.maquina)}<div class="info">${esc(e.ultimo.encarregado)} · ${esc(e.ultimo.frente)}${ehQuinzenal(e) ? ' · parte a cada 15 dias' : ''}</div></div></li>`).join('')}</ul></div>
    ${precisaParte ? `<div class="card"><h3>Parte diária ${alvo.length > 1 ? 'destes equipamentos' : ''}</h3>
      <div class="sit"><button data-rparte="SIM" class="${E.repParte === 'SIM' ? 'on' : ''}">✅ Peguei${alvo.length > 1 ? ' de todos' : ''}</button>
        <button data-rparte="NÃO" class="${E.repParte === 'NÃO' ? 'on' : ''}">❌ Não peguei</button></div>
      <p class="mini">Se só faltou de alguns, grave aqui e depois abra esses e troque para “Não peguei”. Combustível: abra o equipamento.</p></div>` : ''}
    <div class="card"><button class="bt prim grande" id="btConf">Confirmar e gravar ${alvo.length > 1 ? 'os ' + alvo.length : ''}</button>
    <button class="bt grande" id="btCanc" style="margin-top:8px">Cancelar</button></div>`;
  document.querySelectorAll('[data-rparte]').forEach(b => b.onclick = () => { E.repParte = b.dataset.rparte; telaRepetirTodos(); });
  $('#btConf').onclick = () => { if (precisaParte && !E.repParte) { aviso('Marque se pegou a parte diária.', 3000); return; } repetirOntem(alvo.map(e => e.id), E.repParte); };
  $('#btCanc').onclick = () => ir('hoje');
}
function mostrarDesfazer(regs, texto) {
  const v = document.querySelector('.desfazer'); if (v) v.remove();
  const el = document.createElement('div'); el.className = 'desfazer';
  el.innerHTML = `<span>${esc(texto)}</span><button>Desfazer</button>`;
  document.body.appendChild(el);
  const t = setTimeout(() => el.remove(), ESPERA_ENVIO);
  el.querySelector('button').onclick = async () => {
    clearTimeout(t); el.remove();
    for (const r of regs) { if (E.fila.some(x => x.rid === r.rid)) { E.fila = E.fila.filter(x => x.rid !== r.rid); await BD.apagar('fila', r.rid); } }
    aviso('Desfeito', 1500); if (E.tela === 'hoje') desenhar();
  };
}

/* ------------------------------------------------------------------ apontamento de um equipamento */
function abrir(id) {
  const e = E.dados.equipamentos.find(x => x.id === id); if (!e) return;
  const naFila = E.fila.find(r => r.data === E.data && r.id === id);
  const h = e.hoje && e.hoje.apontada ? e.hoje : null, u = e.ultimo;
  let r;
  if (naFila) r = { ...naFila };
  else if (h) r = { rid: uid(), data: E.data, id, situacao: h.situacao || (h.frente ? 'TRABALHOU' : 'AUSENTE'), encarregado: h.encarregado, frente: h.frente,
    inicio: h.inicio || JORNADA.inicio, termino: h.termino || JORNADA.termino, almoco: h.almoco === '' || h.almoco == null ? JORNADA.almoco : h.almoco,
    parada_inicio: h.parada_inicio || '', parada_termino: h.parada_termino || '', motivo: h.motivo || '', observacao: h.situacao ? limparObs(h.observacao, h.motivo) : h.observacao,
    horimetro: h.horimetro === '' || h.horimetro == null ? '' : h.horimetro, substituir: true, foto_antiga: h.foto || '',
    operador1: h.operador1 || opPadrao(e), horas_op1: h.horas_op1 ?? '', operador2: h.operador2 || '', horas_op2: h.horas_op2 ?? '',
    parte: h.parte || '', combustivel: h.combustivel ? JSON.parse(JSON.stringify(h.combustivel)) : combVazio() };
  else r = { rid: uid(), data: E.data, id, situacao: 'TRABALHOU', encarregado: u?.encarregado || '', frente: u?.frente || '',
    inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco, parada_inicio: '', parada_termino: '', motivo: '', observacao: '',
    horimetro: '', substituir: false, operador1: opPadrao(e), horas_op1: '', operador2: '', horas_op2: '', parte: '', combustivel: combVazio() };
  if (!r.combustivel) r.combustivel = combVazio();
  if (r.parte == null) r.parte = '';
  r.versao_app = VERSAO; delete r.erro; delete r.tentar;
  E.ap = { r, eq: e, inicio: Date.now(), base: JSON.stringify(r), mudou: false, foto: naFila?.foto || null, confirmouAvisos: false,
    jaApontado: !!h && !naFila, conflito: !!naFila?.conflito };
  ir('apontar');
}
/* a OBSERVAÇÕES da planilha tem o prefixo que o próprio app põe (AUSENTE – …): na edição mostra só o texto livre */
function limparObs(t, motivo) {
  let s = String(t || '').trim();
  for (const p of ['AUSENTE', 'QUEBRADO / MANUTENÇÃO', 'SEM ATIVIDADE']) { if (s === p) return ''; if (s.startsWith(p + ' – ')) { s = s.slice(p.length + 3); break; } }
  if (motivo && s === motivo) return '';
  if (motivo && s.startsWith(motivo + ' – ')) s = s.slice(motivo.length + 3);
  return s.trim();
}

function telaApontar() {
  const { r, eq } = E.ap, u = eq.ultimo, d = E.dados;
  $('#titulo').textContent = eq.id + ' · ' + eq.maquina; $('#subtitulo').textContent = br(r.data) + ' · ' + (E.usuario?.nome || '');
  const trab = r.situacao === 'TRABALHOU' || r.situacao === 'TRABALHOU COM PARADA';
  const temPar = r.situacao === 'TRABALHOU COM PARADA' || r.situacao === 'PARADO';
  const precisaLocal = r.situacao !== 'AUSENTE' && !(r.situacao === 'PARADO' && r.motivo === MOTIVO_QUEBRA);
  const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0, h = trab ? Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0) : 0;
  const fotoTxt = E.ap.foto ? `<img class="foto-prev" src="data:image/jpeg;base64,${E.ap.foto.b64}" alt="foto"><button class="bt peq" id="btTirarFoto2">Tirar outra</button>`
    : r.foto_antiga ? `<p class="mini">Já tem foto na planilha. <a href="#" id="btTirarFoto2">Trocar a foto</a></p>` : '';
  if (trab && temDoisOp(r)) {   // mudou horário/almoço/parada: o 1º operador fica com o que sobra
    const h2 = +String(r.horas_op2).replace(',', '.') || 0, h1 = +String(r.horas_op1).replace(',', '.') || 0;
    if (h2 > 0 && h - h2 > 0 && Math.abs(h1 + h2 - h) > 0.02) r.horas_op1 = Math.round((h - h2) * 100) / 100;
  }
  const motivoHtml = temPar ? `<div class="card"><h3>${r.situacao === 'PARADO' ? '2' : '4'}. Motivo da parada</h3>
      <div class="chips">${d.motivos.map(m => `<button data-mot="${esc(m)}" class="${r.motivo === m || (m === 'OUTRO' && r.motivo && !d.motivos.includes(r.motivo)) ? 'on' : ''}">${esc(m)}</button>`).join('')}</div>
      ${r.motivo === 'OUTRO' || (r.motivo && !d.motivos.includes(r.motivo)) ? `<input type="text" id="inMotOutro" maxlength="100" placeholder="Escreva o motivo" value="${esc(r.motivo === 'OUTRO' ? '' : r.motivo)}">` : ''}
      ${r.situacao === 'TRABALHOU COM PARADA' ? `<div class="linha" style="margin-top:6px"><div><label class="campo">Parada – início</label><input type="time" id="inPI" value="${esc(r.parada_inicio)}"></div>
        <div><label class="campo">Parada – término</label><input type="time" id="inPF" value="${esc(r.parada_termino)}"></div></div>
        <div class="horas">Parado: ${fmtH(hp)}</div>` : `<p class="mini">Parado o dia todo (${JORNADA.inicio}–${JORNADA.termino}).</p>`}</div>` : '';
  $('#tela').innerHTML = `
    ${E.ap.conflito || E.fila.find(x => x.rid === r.rid && x.erro) ? `<div class="alerta BLOQUEIA">${esc(E.fila.find(x => x.rid === r.rid)?.erro || '')}</div>` : ''}
    ${E.ap.jaApontado ? `<div class="alerta ATENCAO">Já apontado${eq.hoje.apontador ? ' por ' + esc(eq.hoje.apontador) : ''}. Ao gravar, substitui.</div>` : ''}
    <div class="card"><div class="s">${esc(eq.empresa)} · ${esc(eq.modelo || '—')} · placa ${esc(eq.placa || '—')} · operador ${esc(eq.operador || '—')}</div>
      <div class="mini">${u ? `Último (${br(u.data)}): ${esc(u.encarregado || '—')} · ${esc(u.frente || u.observacao || '—')}` : 'Sem apontamento anterior'}</div></div>
    <div class="card"><h3>1. Situação do dia</h3>
      <div class="sit">${SIT.map(([v, t]) => `<button data-sit="${v}" class="${r.situacao === v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    ${r.situacao !== 'AUSENTE' ? parteHtml(r, eq) : ''}
    ${r.situacao === 'PARADO' ? motivoHtml : ''}
    ${precisaLocal ? `<div class="card"><h3>${r.situacao === 'PARADO' ? '3. Onde está (opcional)' : '2. Encarregado e frente'}</h3>
      ${seletor('enc', 'Encarregado', r.encarregado, eq.top_enc || [], d.listas.encarregados)}
      ${seletor('fr', 'Frente de serviço', r.frente, eq.top_frente || [], d.listas.frentes)}</div>` : ''}
    ${trab ? `<div class="card"><h3>3. Tempo trabalhado</h3>
      <div class="chips"><button id="btJorn">Jornada normal (${JORNADA.inicio}–${JORNADA.termino})</button><button id="btMeio">Meio período (${MEIO.inicio}–${MEIO.termino})</button></div>
      <div class="linha"><div><label class="campo">Início</label><input type="time" id="inIni" value="${esc(r.inicio)}"></div>
        <div><label class="campo">Término</label><input type="time" id="inFim" value="${esc(r.termino)}"></div>
        <div><label class="campo">Almoço (min)</label><input type="number" id="inAlm" min="0" max="180" step="5" value="${esc(r.almoco)}"></div></div>
      <div class="horas">Trabalhado: ${fmtH(h)}${hp ? ` <span class="mini">(já descontada a parada de ${fmtH(hp)})</span>` : ''}</div></div>` : ''}
    ${trab ? operadoresHtml(r, eq, h) : ''}
    ${r.situacao === 'TRABALHOU COM PARADA' ? motivoHtml : ''}
    ${r.situacao !== 'AUSENTE' ? `<div class="card"><button class="bt" id="btIrAbast">⛽ Lançar o abastecimento desta máquina</button>${combResumo(eq)}</div>` : ''}
    <div class="card"><h3>Foto <span class="mini">(opcional – as fotos oficiais seguem no outro app)</span></h3>
      ${fotoTxt || '<button class="bt grande" id="btTirarFoto">📷 Tirar foto</button>'}</div>
    <div class="card"><h3>Horímetro / km <span class="mini">(opcional)</span></h3>
      <input type="number" id="inHor" inputmode="decimal" step="0.1" value="${esc(r.horimetro)}"></div>
    <div class="card"><h3>Observação</h3><textarea id="inObs" maxlength="300" placeholder="texto livre">${esc(r.observacao)}</textarea></div>
    <div id="diag"></div>
    <button class="bt prim grande" id="btGravar">Gravar</button>
    <div class="versao">v${VERSAO}</div>`;
  const muda = () => { E.ap.mudou = JSON.stringify(r) !== E.ap.base; E.ap.confirmouAvisos = false; };
  document.querySelectorAll('[data-sit]').forEach(b => b.onclick = () => { r.situacao = b.dataset.sit; if (r.situacao !== 'TRABALHOU COM PARADA' && r.situacao !== 'PARADO') r.motivo = '';
    if (r.situacao === 'TRABALHOU COM PARADA' && !r.parada_inicio) { r.parada_inicio = ''; r.parada_termino = ''; } muda(); telaApontar(); });
  document.querySelectorAll('[data-mot]').forEach(b => b.onclick = () => { r.motivo = b.dataset.mot; muda(); telaApontar(); });
  const liga = (id, campo, re) => { const el = $('#' + id); if (el) el.onchange = () => { r[campo] = el.value; muda(); if (re) telaApontar(); }; };
  liga('inPI', 'parada_inicio', true); liga('inPF', 'parada_termino', true); liga('inIni', 'inicio', true); liga('inFim', 'termino', true); liga('inAlm', 'almoco', true);
  liga('inHor', 'horimetro'); liga('inObs', 'observacao');
  const mo = $('#inMotOutro'); if (mo) mo.onchange = () => { r.motivo = mo.value.trim().toUpperCase() || 'OUTRO'; muda(); };
  const j = $('#btJorn'); if (j) j.onclick = () => { Object.assign(r, { inicio: JORNADA.inicio, termino: JORNADA.termino, almoco: JORNADA.almoco }); muda(); telaApontar(); };
  const m = $('#btMeio'); if (m) m.onclick = () => { Object.assign(r, { inicio: MEIO.inicio, termino: MEIO.termino, almoco: MEIO.almoco }); muda(); telaApontar(); };
  ['btTirarFoto', 'btTirarFoto2'].forEach(id => { const b = $('#' + id); if (b) b.onclick = ev => { ev.preventDefault(); $('#arqFoto').click(); }; });
  ligarSeletor('enc', v => { r.encarregado = v; muda(); });
  ligarSeletor('fr', v => { r.frente = v; muda(); });
  ligarSeletor('op', v => { r.operador1 = String(v).toUpperCase(); muda(); });
  ligarSeletor('op2', v => { r.operador2 = String(v).toUpperCase(); muda(); });
  const b2 = $('#btOp2'); if (b2) b2.onclick = () => { r.operador2 = ''; r.horas_op2 = ''; r.horas_op1 = ''; E.ap.doisOp = true; muda(); telaApontar(); };
  const b1 = $('#btOp1'); if (b1) b1.onclick = () => { r.operador2 = ''; r.horas_op2 = ''; r.horas_op1 = ''; E.ap.doisOp = false; muda(); telaApontar(); };
  const ih1 = $('#inH1'), ih2 = $('#inH2'), tot = horasDoDia(r);
  if (ih2) ih2.onchange = () => { r.horas_op2 = ih2.value; const v = +String(ih2.value).replace(',', '.'); if (v > 0 && v < tot) r.horas_op1 = Math.round((tot - v) * 100) / 100; muda(); telaApontar(); };
  if (ih1) ih1.onchange = () => { r.horas_op1 = ih1.value; const v = +String(ih1.value).replace(',', '.'); if (v > 0 && v < tot) r.horas_op2 = Math.round((tot - v) * 100) / 100; muda(); telaApontar(); };
  ligarParteComb(r, muda);
  const ia = $('#btIrAbast'); if (ia) ia.onclick = () => { if (E.ap.mudou && !confirm('Sair sem gravar este apontamento?')) return; E.ap = null; abrirAbast(eq.id, 'apontar'); };
  $('#btGravar').onclick = gravar;
}

/* ------------------------------------------------------------------ parte diária e combustível (1.2.0) */
function parteHtml(r, eq) {
  if (ehQuinzenal(eq)) {
    const ult = eq.ultima_parte && eq.ultima_parte <= r.data ? eq.ultima_parte : '', dias = ult ? diasEntre(ult, r.data) : null, lim = cfg().dias_parte_quinzenal;
    return `<div class="card"><h3>Parte diária</h3>
      <p class="mini">${esc(eq.empresa)} entrega a parte a cada ${lim} dias. Última recebida: <b>${ult ? br(ult) + ' (há ' + dias + ' dia' + (dias === 1 ? '' : 's') + ')' : 'nenhuma registrada'}</b>.</p>
      ${(dias == null || dias > lim) && r.parte !== 'SIM' ? `<div class="alerta ATENCAO">Passou de ${lim} dias: cobre a parte da ${esc(eq.empresa)}.</div>` : ''}
      <div class="chips"><button data-parte="SIM" class="${r.parte === 'SIM' ? 'on' : ''}">✅ Recebi hoje a parte da quinzena</button></div></div>`;
  }
  return `<div class="card"><h3>Parte diária</h3>
    <div class="sit"><button data-parte="SIM" class="${r.parte === 'SIM' ? 'on' : ''}">✅ Peguei</button><button data-parte="NÃO" class="${r.parte === 'NÃO' ? 'on' : ''}">❌ Não peguei</button></div></div>`;
}
function combHtml(r, titulo, galao) {   // galao: só "abasteceu", sem horímetro
  const c = r.combustivel, C = cfg();
  const itens = c.abasteceu === 'SIM' ? c.itens.map((x, i) => `<div class="comb-item">
      ${c.itens.length > 1 ? `<div class="mini"><b>${i + 1}º abastecimento</b> <a href="#" data-crem="${i}">remover</a></div>` : ''}
      <div class="chips">${C.tipos_comb.map(t => `<button data-ctipo="${i}|${esc(t)}" class="${x.tipo === t ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>
      <div class="linha"><div><label class="campo">Litros</label><input type="number" id="inCL${i}" inputmode="decimal" step="0.1" min="0" value="${esc(x.litros)}"></div>
        ${galao ? '' : `<div><label class="campo">Horímetro / km</label><input type="number" id="inCH${i}" inputmode="decimal" step="0.1" min="0" value="${esc(x.horimetro)}"></div>`}</div></div>`).join('')
    + (c.itens.length < MAX_ITENS_COMB ? '<button class="bt peq" id="btCMais">+ outro abastecimento (ex.: ARLA)</button>' : '') : '';
  const outro = c.abasteceu === 'NÃO' && (c.motivo === 'OUTRO' || (c.motivo && !C.motivos_comb.includes(c.motivo)));
  const nao = c.abasteceu === 'NÃO' ? `<div class="chips">${C.motivos_comb.map(m => `<button data-cmot="${esc(m)}" class="${c.motivo === m || (m === 'OUTRO' && outro) ? 'on' : ''}">${esc(m)}</button>`).join('')}</div>
      ${outro ? `<input type="text" id="inCMotOutro" maxlength="100" placeholder="Escreva o motivo" value="${esc(c.motivo === 'OUTRO' ? '' : c.motivo)}">` : ''}` : '';
  return `<div class="card"><h3>${titulo || '⛽ Combustível <span class="mini">(opcional)</span>'}</h3>
    ${galao ? '' : `<div class="sit"><button data-comb="SIM" class="${c.abasteceu === 'SIM' ? 'on' : ''}">⛽ Abasteceu</button><button data-comb="NÃO" class="${c.abasteceu === 'NÃO' ? 'on' : ''}">Não abasteceu</button></div>`}
    ${itens}${nao}
    ${c.abasteceu && !galao ? '<p class="mini"><a href="#" data-comb="">Limpar (não informar combustível)</a></p>' : ''}</div>`;
}
function ligarParteComb(r, muda) {
  const c = r.combustivel;
  document.querySelectorAll('[data-parte]').forEach(b => b.onclick = () => { const v = b.dataset.parte; r.parte = r.parte === v && ehQuinzenal(E.ap.eq) ? '' : v; muda(); desenhar(); });
  document.querySelectorAll('[data-comb]').forEach(b => b.onclick = ev => { ev.preventDefault(); c.abasteceu = b.dataset.comb;
    if (c.abasteceu === 'SIM' && !c.itens.length) c.itens.push({ tipo: cfg().tipos_comb[0], litros: '', horimetro: r.horimetro || '' });
    if (c.abasteceu !== 'SIM') c.itens = [];
    if (c.abasteceu !== 'NÃO') c.motivo = '';
    muda(); desenhar(); });
  document.querySelectorAll('[data-ctipo]').forEach(b => b.onclick = () => { const [i, t] = b.dataset.ctipo.split('|'); c.itens[+i].tipo = t; muda(); desenhar(); });
  document.querySelectorAll('[data-crem]').forEach(b => b.onclick = ev => { ev.preventDefault(); c.itens.splice(+b.dataset.crem, 1); muda(); desenhar(); });
  document.querySelectorAll('[data-cmot]').forEach(b => b.onclick = () => { c.motivo = b.dataset.cmot; muda(); desenhar(); });
  c.itens.forEach((x, i) => { const l = $('#inCL' + i), h = $('#inCH' + i);
    if (l) l.onchange = () => { x.litros = l.value; muda(); }; if (h) h.onchange = () => { x.horimetro = h.value; muda(); }; });
  const mais = $('#btCMais'); if (mais) mais.onclick = () => { const livre = t => !c.itens.some(x => x.tipo === t);   // 2º abastecimento: normalmente o ARLA da máquina a diesel
    c.itens.push({ tipo: (cfg().tipos_comb.includes('ARLA 32') && livre('ARLA 32') ? 'ARLA 32' : cfg().tipos_comb.find(livre)) || cfg().tipos_comb[0], litros: '', horimetro: c.itens[0]?.horimetro || '' }); muda(); desenhar(); };
  const mo = $('#inCMotOutro'); if (mo) mo.onchange = () => { c.motivo = mo.value.trim().toUpperCase() || 'OUTRO'; muda(); };
}

/* horas por operador: 1 operador = todas as horas do dia; 2 operadores = divide (a soma tem de bater) */
const horasDoDia = r => { const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0; return Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0); };
const temDoisOp = r => !!(E.ap && E.ap.doisOp) || !!r.operador2;
function operadoresHtml(r, eq, h) {
  const top = [...new Set([eq.operador, eq.ultimo?.operador1, eq.ultimo?.operador2].filter(Boolean))];
  const lista = [...new Set([...(E.dados.listas.operadores || []), ...top])];
  if (!temDoisOp(r)) return `<div class="card"><h3>Operador</h3>
      ${seletor('op', 'Quem operou', r.operador1, top, lista)}
      <div class="mini">Fica com as ${fmtH(h)} do dia.</div>
      <button class="bt" id="btOp2" style="margin-top:8px">+ 2º operador (dividir as horas)</button></div>`;
  const h1 = +String(r.horas_op1).replace(',', '.') || 0, h2 = +String(r.horas_op2).replace(',', '.') || 0, soma = h1 + h2;
  return `<div class="card"><h3>Operadores (2)</h3>
      ${seletor('op', '1º operador', r.operador1, top, lista)}
      <label class="campo" for="inH1">Horas do 1º</label><input type="number" id="inH1" inputmode="decimal" step="0.1" min="0" value="${esc(r.horas_op1)}">
      ${seletor('op2', '2º operador', r.operador2, top.filter(x => x !== r.operador1), lista)}
      <label class="campo" for="inH2">Horas do 2º</label><input type="number" id="inH2" inputmode="decimal" step="0.1" min="0" value="${esc(r.horas_op2)}">
      <div class="horas" style="color:${Math.abs(soma - h) > 0.02 ? 'var(--verm)' : 'var(--verde)'}">Soma: ${fmtH(soma)} de ${fmtH(h)}</div>
      <button class="bt peq" id="btOp1">Voltar para 1 operador</button></div>`;
}

/* lista própria com busca (o <datalist> não abre no Android) – os 5 mais usados por este equipamento aparecem primeiro */
function seletor(k, rot, valor, top, todos) {
  return `<label class="campo">${rot}</label>
    <div class="chips">${top.filter(x => todos.includes(x)).map(x => `<button data-top-${k}="${esc(x)}" class="${x === valor ? 'on' : ''}">${esc(x)}</button>`).join('')}</div>
    <input type="text" id="in-${k}" value="${esc(valor)}" placeholder="toque para escolher ou digite 3 letras" autocomplete="off">
    <ul class="busca-res" id="res-${k}" hidden></ul>`;
}
function ligarSeletor(k, definir) {
  const inp = $('#in-' + k); if (!inp) return;
  const todos = k === 'enc' ? E.dados.listas.encarregados : k === 'fr' ? E.dados.listas.frentes : (E.dados.listas.operadores || []);
  const ul = $('#res-' + k);
  const mostra = () => { const b = norm(inp.value); const l = todos.filter(x => !b || norm(x).includes(b)).slice(0, 60);
    ul.innerHTML = l.map(x => `<li data-v="${esc(x)}">${esc(x)}</li>`).join('') || '<li class="muted">Nada com esse nome na LISTAS.</li>'; ul.hidden = false;
    ul.querySelectorAll('li[data-v]').forEach(li => li.onpointerdown = ev => { ev.preventDefault(); inp.value = li.dataset.v; ul.hidden = true; definir(li.dataset.v); telaApontar(); }); };
  inp.onfocus = mostra; inp.oninput = mostra;
  inp.onblur = () => setTimeout(() => { ul.hidden = true; const ex = todos.find(x => norm(x) === norm(inp.value)); definir(ex || (inp.value ? inp.value : '')); }, 150);
  document.querySelectorAll(`[data-top-${k}]`).forEach(b => b.onclick = () => { definir(b.getAttribute(`data-top-${k}`)); telaApontar(); });
}

/* foto: reduz no celular (até ~300 KB) e carimba data, hora e ID na imagem */
$('#arqFoto').onchange = async ev => {
  const f = ev.target.files && ev.target.files[0]; ev.target.value = '';
  const alvo = E.tela === 'abastecer' ? E.ab : E.ap;
  if (!f || !alvo) return;
  try {
    const img = await new Promise((ok, falha) => { const i = new Image(); i.onload = () => ok(i); i.onerror = falha; i.src = URL.createObjectURL(f); });
    let lado = 1280, q = 0.7, b64 = '';
    const agora = new Date(), hora = agora.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    for (let t = 0; t < 6; t++) {
      const esc_ = Math.min(1, lado / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * esc_); c.height = Math.round(img.height * esc_);
      const g = c.getContext('2d'); g.drawImage(img, 0, 0, c.width, c.height);
      const txt = `${alvo.eq.id} · ${br(alvo.r.data)} ${hora} · ${E.ab === alvo ? 'ABASTECIMENTO · ' : ''}${E.usuario.nome}`;
      const fs = Math.max(14, Math.round(c.width / 32)); g.font = `bold ${fs}px sans-serif`;
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, c.height - fs * 1.8, c.width, fs * 1.8);
      g.fillStyle = '#fff'; g.fillText(txt, fs * 0.5, c.height - fs * 0.55);
      b64 = c.toDataURL('image/jpeg', q).split(',')[1];
      if (b64.length * 0.75 <= 300 * 1024) break;
      lado = Math.round(lado * 0.8); q = Math.max(0.45, q - 0.08);
    }
    URL.revokeObjectURL(img.src);
    alvo.foto = { b64, hora: hora.replace(':', '') }; alvo.mudou = true; alvo.confirmouAvisos = false; desenhar();
  } catch (e) { aviso('Não consegui ler a foto. Tente de novo.', 3000); }
};

/* diagnóstico na hora de gravar: ⛔ bloqueia · ⚠ avisa (pede um segundo toque) */
function diagnosticoData() { if (E.data > hojeISO()) return 'Data futura: não pode apontar.'; return ''; }
function diagnostico(r, ap) {
  const B = [], A = [];
  const d = E.dados, L = d.listas, eq = ap.eq;
  const trab = r.situacao.startsWith('TRABALHOU'), temPar = r.situacao === 'TRABALHOU COM PARADA' || r.situacao === 'PARADO';
  const dt = diagnosticoData(); if (dt) B.push(dt);
  if (diasEntre(r.data, hojeISO()) > DIAS_ATRAS_AVISO) { if (!String(r.observacao || '').trim()) B.push(`Data com mais de ${DIAS_ATRAS_AVISO} dias para trás: escreva o motivo na observação.`); else A.push(`Data com mais de ${DIAS_ATRAS_AVISO} dias para trás.`); }
  if (trab && (!r.encarregado || !r.frente)) B.push('Escolha o encarregado e a frente.');
  if (r.encarregado && !L.encarregados.includes(r.encarregado)) B.push('Encarregado fora da LISTAS: escolha da lista.');
  if (r.frente && !L.frentes.includes(r.frente)) B.push('Frente fora da LISTAS: escolha da lista.');
  if (!L.apontadores.includes(E.usuario.nome)) B.push(`O seu nome (${E.usuario.nome}) não está na LISTAS de APONTADORES: avise o administrador.`);
  const hp = r.situacao === 'TRABALHOU COM PARADA' ? horas(r.parada_inicio, r.parada_termino, 0) : 0, h = trab ? Math.max(horas(r.inicio, r.termino, r.almoco) - hp, 0) : 0;
  if (trab) {
    if (!r.inicio || !r.termino) B.push('Preencha início e término.');
    else if (min(r.inicio) === min(r.termino)) B.push('Início e término iguais.');
    else if (min(r.termino) < min(r.inicio)) A.push(`Turno da noite: termina no dia seguinte às ${r.termino}.`);
    if (!(h > 0)) B.push(hp ? 'A parada ocupa o dia todo: use “Parado o dia todo”.' : 'TRABALHOU com 0 h: confira os horários e o almoço.');
  }
  if (temPar && !r.motivo) B.push('Escolha o motivo da parada.');
  if (trab) {
    const opsL = L.operadores || [];
    if (!r.operador1) B.push('Escolha o operador.');
    else if (opsL.length && !opsL.includes(r.operador1)) A.push(`Operador novo (não está na FROTA nem em apontamentos): ${r.operador1}.`);
    if (temDoisOp(r)) {
      const h1 = +String(r.horas_op1).replace(',', '.') || 0, h2 = +String(r.horas_op2).replace(',', '.') || 0;
      if (!r.operador2) B.push('Escolha o 2º operador ou toque em “Voltar para 1 operador”.');
      else if (norm(r.operador2) === norm(r.operador1)) B.push('Os dois operadores são o mesmo.');
      else if (opsL.length && !opsL.includes(r.operador2)) A.push(`Operador novo (não está na FROTA nem em apontamentos): ${r.operador2}.`);
      if (!(h1 > 0) || !(h2 > 0)) B.push('Preencha as horas de cada operador.');
      else if (Math.abs(h1 + h2 - h) > 0.02) B.push(`A soma das horas dos operadores (${fmtH(h1 + h2)}) tem de dar as horas trabalhadas (${fmtH(h)}).`);
    }
  }
  if (r.motivo === 'OUTRO') B.push('Escreva o motivo (OUTRO).');
  if (r.situacao === 'TRABALHOU COM PARADA') {
    if (!r.parada_inicio || !r.parada_termino) B.push('Preencha início e término da parada.');
    else if (min(r.parada_inicio) === min(r.parada_termino)) B.push('Parada com início e término iguais.');
    if (min(r.inicio) < min(r.termino) && min(r.parada_inicio) < min(r.parada_termino) && (min(r.parada_inicio) < min(r.inicio) || min(r.parada_termino) > min(r.termino)))
      A.push(`A parada (${r.parada_inicio}–${r.parada_termino}) fica fora do horário de trabalho (${r.inicio}–${r.termino}).`);
  }
  if (h > HORAS_AVISO) A.push(`Mais de ${HORAS_AVISO} h trabalhadas (${fmtH(h)}).`);
  if (r.situacao !== 'AUSENTE' && !ehQuinzenal(eq) && !r.parte) B.push('Marque se pegou a parte diária (Peguei / Não peguei).');
  const c = r.combustivel || combVazio();   // 1.3.0: o combustível saiu do apontamento (tela ABASTECIMENTO); fica só para registros antigos da fila
  if (r.situacao !== 'AUSENTE' && c.abasteceu === 'SIM') {
    const horAnt = eq.ultimo && eq.ultimo.horimetro !== '' && eq.ultimo.horimetro != null ? +eq.ultimo.horimetro : null;
    c.itens.forEach((x, i) => {
      const q = c.itens.length > 1 ? ` (${i + 1}º abastecimento)` : '';
      if (!x.tipo) B.push('Escolha o tipo de combustível' + q + '.');
      if (!(numBR(x.litros) > 0)) B.push('Preencha os litros abastecidos' + q + '.');
      if (x.horimetro === '' || x.horimetro == null) A.push('Abastecimento sem horímetro/km' + q + ': o relatório não calcula o consumo.');
      else if (horAnt != null && numBR(x.horimetro) < horAnt) A.push(`Horímetro/km do abastecimento menor que o último (${horAnt})${q}.`);
    });
  }
  if (r.situacao !== 'AUSENTE' && c.abasteceu === 'NÃO' && (!c.motivo || c.motivo === 'OUTRO')) B.push(c.motivo === 'OUTRO' ? 'Escreva o motivo de não ter abastecido (OUTRO).' : 'Escolha o motivo de não ter abastecido.');
  const hAnt = eq.ultimo && eq.ultimo.horimetro !== '' && eq.ultimo.horimetro != null ? +eq.ultimo.horimetro : null;
  if (r.horimetro !== '' && r.horimetro != null && hAnt != null && +r.horimetro < hAnt) A.push(`Horímetro/km menor que o último (${hAnt}).`);
  return { B, A };
}

async function gravar() {
  const ap = E.ap, r = ap.r;
  const { B, A } = diagnostico(r, ap);
  const box = $('#diag');
  if (B.length || (A.length && !ap.confirmouAvisos)) {
    box.innerHTML = B.map(m => `<div class="alerta BLOQUEIA">⛔ ${esc(m)}</div>`).join('') + A.map(m => `<div class="alerta ATENCAO">⚠ ${esc(m)}</div>`).join('')
      + (!B.length ? '<p class="mini">Confira os avisos. Se estiver certo, toque em Gravar de novo.</p>' : '');
    ap.confirmouAvisos = !B.length; ap.erros = (ap.erros || 0) + B.length;
    box.scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  if (ap.jaApontado && !ap.confirmouSubst && !confirm(`Este equipamento já está apontado${ap.eq.hoje.apontador ? ' por ' + ap.eq.hoje.apontador : ''}. Substituir?`)) return;
  const base = JSON.parse(ap.base);
  const mudados = ['situacao', 'encarregado', 'frente', 'inicio', 'termino', 'almoco', 'parada_inicio', 'parada_termino', 'motivo', 'observacao', 'horimetro', 'operador1', 'operador2', 'horas_op2', 'parte'].filter(k => String(base[k] ?? '') !== String(r[k] ?? '')).length + (ap.foto ? 1 : 0)
    + (JSON.stringify(base.combustivel || {}) !== JSON.stringify(r.combustivel || {}) ? 1 : 0);
  const reg = { ...r, substituir: !!(r.substituir || ap.jaApontado || ap.conflito), manter_foto: !ap.foto && !!r.foto_antiga,
    foto: ap.foto || undefined, uso: { segundos: Math.round((Date.now() - ap.inicio) / 1000), mudados, repetir: false, avisos: A.join(' | ').slice(0, 200) } };
  delete reg.foto_antiga; delete reg.erro; delete reg.conflito; delete reg.tentar;
  if (reg.situacao !== 'TRABALHOU COM PARADA') { reg.parada_inicio = ''; reg.parada_termino = ''; }
  if (reg.situacao === 'PARADO') { reg.parada_inicio = JORNADA.inicio; reg.parada_termino = JORNADA.termino; }
  if (!reg.situacao.startsWith('TRABALHOU')) { reg.operador1 = ''; reg.horas_op1 = ''; reg.operador2 = ''; reg.horas_op2 = ''; }
  else if (!temDoisOp(reg)) { reg.operador2 = ''; reg.horas_op2 = ''; reg.horas_op1 = Math.round(horasDoDia(reg) * 100) / 100; }
  reg.operador1 = String(reg.operador1 || '').toUpperCase().trim(); reg.operador2 = String(reg.operador2 || '').toUpperCase().trim();
  if (reg.situacao === 'AUSENTE') reg.parte = '';
  delete reg.combustivel;   // 1.3.0: abastecimento tem tela própria
  E.fila = E.fila.filter(x => !(x.data === reg.data && x.id === reg.id));
  for (const x of await BD.todos('fila')) if (x.data === reg.data && x.id === reg.id) await BD.apagar('fila', x.rid);
  E.fila.push(reg); await BD.gravar('fila', reg, reg.rid);
  E.ap = null;
  mostrarDesfazer([reg], `${reg.id} gravado`);
  agendarEnvio();
  const prox = proximoPendente(reg.id);
  if (prox) { abrir(prox); aviso(`Gravado. Próximo: ${prox}`, 2000); } else { ir('hoje'); aviso('Gravado. Não falta nenhum!', 2500); }
}
function proximoPendente(atual) {
  const l = (E.dados?.equipamentos || []).filter(e => !estadoEq(e)[0] && e.id !== atual);
  const ondeF = e => (e.hoje?.frente) || e.ultimo?.frente || '';
  l.sort((a, b) => (E.ordem === 'id' ? 0 : ondeF(a).localeCompare(ondeF(b))) || a.id.localeCompare(b.id, 'pt', { numeric: true }));
  return l[0]?.id || '';
}

/* ------------------------------------------------------------------ configurações */
function telaConfig() {
  $('#titulo').textContent = 'Configurações'; $('#subtitulo').textContent = '';
  $('#tela').innerHTML = `<div class="card"><p><b>${esc(E.usuario.nome)}</b><br><span class="mini">${esc(E.usuario.email)} · ${esc(E.usuario.perfil)}</span></p>
      <p class="mini">Aparelho: ${esc(E.aparelho)} · fila: ${E.fila.length} apontamento(s) · ${E.filaAb.length} abastecimento(s)</p>
      ${E.usuario.perfil === 'ADMIN' ? '<button class="bt grande" id="btRel2" style="margin-bottom:8px">📄 Relatório (semana / quinzena) – PDF</button>' : ''}
      <button class="bt grande" id="btEnviar">☁ Enviar a fila agora</button>
      <button class="bt grande" id="btSair" style="margin-top:8px">Sair (trocar de conta)</button></div>
    <div class="versao">v${VERSAO} – ${DATA_VERSAO}</div>`;
  const b2 = $('#btRel2'); if (b2) b2.onclick = () => ir('relatorio');
  $('#btEnviar').onclick = () => { E.fila.concat(E.filaAb).forEach(r => { if (r.erro) r.tentar = true; }); enviarFila(); aviso('Enviando…', 1500); };
  $('#btSair').onclick = async () => {
    if ((E.fila.length + E.filaAb.length) && !confirm(`Ainda há ${E.fila.length + E.filaAb.length} lançamento(s) na fila. Eles continuam guardados e sobem quando alguém entrar de novo. Sair?`)) return;
    E.usuario = null; await BD.apagar('cfg', 'usuario'); try { google.accounts.id.disableAutoSelect(); } catch (e) { /* sem GSI */ } ir('login');
  };
}

/* ------------------------------------------------------------------ INÍCIO: escolha Apontamento / Abastecimento (1.3.0) */
function resumoAbast(d) {
  const eqs = d ? d.equipamentos : [], tot = {}; let n = 0, nao = 0;
  eqs.forEach(e => { const c = combDe(e); if (!c) return;
    if (c.abasteceu === 'SIM') { n++; c.itens.forEach(x => { tot[x.tipo] = (tot[x.tipo] || 0) + (numBR(x.litros) || 0); }); } else if (c.abasteceu === 'NÃO') nao++; });
  const cg = d && d.galao ? combDe(d.galao) : null;
  const galao = cg && cg.abasteceu === 'SIM' ? fmtL(cg.itens.reduce((a, x) => a + (numBR(x.litros) || 0), 0)) : '';
  return { n, nao, tot, galao, txt: Object.keys(tot).length ? Object.entries(tot).map(([t, l]) => fmtL(l) + ' ' + (t === 'DIESEL S10' ? 'diesel' : t.split(' ')[0].toLowerCase())).join(' + ') : '0 L' };
}
function telaInicio() {
  $('#titulo').textContent = 'Olá, ' + (E.usuario?.nome || ''); $('#subtitulo').textContent = 'Equipamentos 1312 · v' + VERSAO;
  const d = E.dados && E.dados.data === E.data ? E.dados : null;
  const eqs = d ? d.equipamentos : [];
  const apont = eqs.filter(e => ['ok', 'aviso', 'fila'].includes(estadoEq(e)[0])).length;
  const ab = resumoAbast(d), adm = E.usuario?.perfil === 'ADMIN';
  $('#tela').innerHTML = `
    <div class="card"><div class="linha"><input type="date" id="inData" value="${E.data}" max="${hojeISO()}"><button class="bt" id="btLer">${E.buscando ? 'Lendo…' : '↻ Ler planilha'}</button></div>
      ${!d ? `<p class="mini">${E.buscando ? 'Lendo a planilha…' : (E.erroNuvem ? 'Não leu a planilha: ' + esc(E.erroNuvem) : 'Toque em “Ler planilha”.')}</p>` : ''}</div>
    <div class="modulos">
      <button class="modulo" id="btModAp"><span class="ico">📋</span><b>1. Apontamento</b>
        <span class="mod-sub">${d ? `Apontados ${apont} de ${eqs.length}` : '—'}</span>
        <span class="barra"><span style="width:${eqs.length ? Math.round(apont / eqs.length * 100) : 0}%"></span></span></button>
      <button class="modulo" id="btModAb"><span class="ico">⛽</span><b>2. Abastecimento</b>
        <span class="mod-sub">${d ? `${ab.n} abastecido(s) · ${ab.txt}${ab.galao ? ' · galão ' + ab.galao : ''}` : '—'}</span></button>
    </div>
    <div class="atalhos">
      <button id="atRep"><span>↺</span>Repetir ontem</button>
      <button id="atFolha"><span>🖨</span>Folha do abastecimento</button>
      ${adm ? '<button id="atRel"><span>📄</span>Relatório</button>' : ''}
      <button id="atCfg"><span>⚙</span>Configurações</button>
    </div>
    ${faixaHtml()}
    <div class="versao">v${VERSAO} – ${DATA_VERSAO}</div>`;
  $('#inData').onchange = trocarDia; $('#btLer').onclick = () => buscarDados(true);
  $('#btModAp').onclick = () => ir('hoje'); $('#btModAb').onclick = () => ir('abast');
  $('#atRep').onclick = () => { E.repIds = null; E.repParte = ''; ir(d ? 'todos' : 'hoje'); };
  $('#atFolha').onclick = () => ir('folha');
  const ar = $('#atRel'); if (ar) ar.onclick = () => ir('relatorio');
  $('#atCfg').onclick = () => ir('config');
}

/* ------------------------------------------------------------------ ABASTECIMENTO (tela própria, igual à folha de papel) */
const combDe = e => {
  const f = E.filaAb.find(x => x.data === E.data && x.id === e.id);
  if (f) return Object.assign({}, f.combustivel, { fila: true, erro: f.erro || '' });
  return e.comb_dia || (e.hoje && e.hoje.combustivel) || null;
};
const identEq = e => { const f = E.fila.find(r => r.data === E.data && r.id === e.id);   // modelo - operador do dia (apontamento, mesmo na fila)
  return [e.modelo, (f && f.operador1) || (e.hoje && e.hoje.operador1) || e.operador].filter(Boolean).join(' - '); };
function combResumo(e) {
  const c = combDe(e); if (!c || !c.abasteceu) return '<p class="mini">Ainda sem abastecimento lançado hoje.</p>';
  return c.abasteceu === 'SIM' ? `<p class="mini">Lançado: ${c.itens.map(x => fmtL(numBR(x.litros)) + ' ' + esc(x.tipo)).join(' + ')}${c.fila ? ' (na fila)' : ''}</p>`
    : `<p class="mini">Lançado: não abasteceu – ${esc(c.motivo)}</p>`;
}
function telaAbast() {
  $('#titulo').textContent = 'Abastecimento – ' + br(E.data); $('#subtitulo').textContent = (E.usuario?.nome || '') + ' · v' + VERSAO;
  const d = E.dados && E.dados.data === E.data ? E.dados : null;
  if (!d) { $('#tela').innerHTML = `<div class="card"><p>${E.buscando ? 'Lendo a planilha…' : 'Sem dados deste dia no celular.'}</p><button class="bt prim grande" id="btLer">Ler a planilha</button></div>${faixaHtml()}`;
    $('#btLer').onclick = () => buscarDados(true); return; }
  const ab = resumoAbast(d), b = norm(E.buscaAb);
  const lista = d.equipamentos.filter(e => !b || norm([e.id, e.maquina, e.empresa, e.modelo, e.placa, e.operador].join(' ')).includes(b))
    .sort((a, c) => String(a.maquina).localeCompare(String(c.maquina)) || a.id.localeCompare(c.id, 'pt', { numeric: true }));
  const card = e => { const c = combDe(e);
    const cls = !c || !c.abasteceu ? '' : c.erro ? 'erro' : c.fila ? 'fila' : c.abasteceu === 'SIM' ? 'ok' : 'nao';
    const st = !c || !c.abasteceu ? 'não lançado' : c.erro ? '⛔ ' + c.erro : c.abasteceu === 'SIM'
      ? '⛽ ' + c.itens.map(x => fmtL(numBR(x.litros)) + ' ' + x.tipo + (x.horimetro !== '' && x.horimetro != null ? ' · hor ' + String(x.horimetro).replace('.', ',') : '')).join(' + ') + (c.fila ? ' · na fila' : c.por ? ' · por ' + c.por : '')
      : 'não abasteceu – ' + c.motivo + (c.fila ? ' · na fila' : '');
    if (e.galao) return `<div class="eq ${cls}" data-ab="${esc(e.id)}"><div class="corpo"><div class="t">🛢 GALÃO RESERVA</div>
      <div class="s">reserva da obra · não sai na folha impressa</div><div class="s"><b>${esc(st)}</b></div></div></div>`;
    return `<div class="eq ${cls}" data-ab="${esc(e.id)}"><div class="corpo"><div class="t">${esc(e.maquina)} · ${esc(e.id)}</div>
      <div class="s">${esc(e.placa || '—')} · ${esc(identEq(e) || '—')} · ${esc(e.empresa)}</div><div class="s"><b>${esc(st)}</b></div></div></div>`; };
  $('#tela').innerHTML = `
    <div class="card"><div class="linha"><input type="date" id="inData" value="${E.data}" max="${hojeISO()}"><button class="bt" id="btLer">${E.buscando ? 'Lendo…' : '↻ Ler planilha'}</button></div>
      <div class="placar">${ab.n} máquina(s) abastecida(s) · ${ab.txt}<small>${ab.galao ? '🛢 galão reserva: ' + ab.galao + ' · ' : ''}${ab.nao ? ab.nao + ' marcada(s) sem abastecimento · ' : ''}toque na máquina para lançar</small></div>
      <button class="bt prim grande" id="btFolha" style="margin-top:8px">🖨 Folha do dia – enviar PDF ou imprimir</button></div>
    ${faixaHtml()}
    ${d.galao ? `<div class="galao">${card(d.galao).replace('class="eq ', 'class="eq galao-eq ')}</div>` : ''}
    <div class="card"><input type="search" id="inBuscaAb" placeholder="Procurar máquina, placa, operador…" value="${esc(E.buscaAb)}"></div>
    <div id="lista">${lista.map(card).join('') || '<div class="card vazio">Nada com esse nome.</div>'}</div>
    <div class="versao">v${VERSAO}</div>`;
  $('#inData').onchange = trocarDia; $('#btLer').onclick = () => buscarDados(true);
  $('#btFolha').onclick = () => ir('folha');
  $('#inBuscaAb').oninput = ev => { E.buscaAb = ev.target.value; const p = ev.target.selectionStart; telaAbast(); const i = $('#inBuscaAb'); i.focus(); i.setSelectionRange(p, p); };
  document.querySelectorAll('[data-ab]').forEach(el => el.onclick = () => abrirAbast(el.dataset.ab, 'abast'));
}
function abrirAbast(id, de) {
  const e = E.dados.equipamentos.find(x => x.id === id) || (E.dados.galao && E.dados.galao.id === id ? E.dados.galao : null); if (!e) return;
  const naFila = E.filaAb.find(x => x.data === E.data && x.id === id);
  const atual = e.comb_dia || null;
  const comb = naFila ? JSON.parse(JSON.stringify(naFila.combustivel)) : atual && atual.abasteceu
    ? { abasteceu: atual.abasteceu, itens: JSON.parse(JSON.stringify(atual.itens || [])), motivo: atual.motivo || '' }
    : { abasteceu: 'SIM', itens: [{ tipo: cfg().tipos_comb[0], litros: '', horimetro: '' }], motivo: '' };
  const r = { rid: uid(), data: E.data, id, combustivel: comb, substituir: !!(atual && atual.abasteceu), foto_antiga: (atual && atual.foto) || '' };
  E.ab = { r, eq: e, inicio: Date.now(), base: JSON.stringify(r), mudou: false, foto: naFila?.foto || null, confirmouAvisos: false, de: de || 'abast',
    jaLancado: !!(atual && atual.abasteceu) && !naFila, erro: naFila?.erro || '' };
  ir('abastecer');
}
function telaAbastecer() {
  const { r, eq } = E.ab, c = r.combustivel, u = eq.ultimo_hor_comb;
  $('#titulo').textContent = eq.galao ? 'Galão reserva' : eq.maquina + ' · ' + eq.id; $('#subtitulo').textContent = 'Abastecimento · ' + br(r.data);
  const fotoTxt = E.ab.foto ? `<img class="foto-prev" src="data:image/jpeg;base64,${E.ab.foto.b64}" alt="foto"><button class="bt peq" id="btTirarFoto2">Tirar outra</button>`
    : r.foto_antiga ? '<p class="mini">Já tem foto na planilha. <a href="#" id="btTirarFoto2">Trocar a foto</a></p>' : '';
  $('#tela').innerHTML = `
    ${E.ab.erro ? `<div class="alerta BLOQUEIA">${esc(E.ab.erro)}</div>` : ''}
    ${E.ab.jaLancado ? `<div class="alerta ATENCAO">Já lançado${eq.comb_dia.por ? ' por ' + esc(eq.comb_dia.por) : ''}. Ao gravar, substitui.</div>` : ''}
    ${eq.galao ? '<div class="card galao-info">🛢 <b>Galão reserva</b><br><span class="mini">Lance quantos litros foram colocados no galão. Fica na planilha e no relatório, mas não sai na folha impressa.</span></div>' : `<div class="card folha-eq"><div><span>Placa / patrimônio</span><b>${esc(eq.placa || '—')}</b></div><div><span>Identificação</span><b>${esc(identEq(eq) || '—')}</b></div>
      <div><span>Empresa</span><b>${esc(eq.empresa)}</b></div><div><span>Último horímetro/km</span><b>${u ? String(u.h).replace('.', ',') + ' (' + br(u.data) + ')' : '—'}</b></div></div>`}
    ${combHtml(r, eq.galao ? '🛢 Abastecimento do galão' : '⛽ Abastecimento', eq.galao)}
    <div class="card"><h3>Foto <span class="mini">(opcional – ${eq.galao ? 'galão' : 'horímetro / bomba'})</span></h3>${fotoTxt || '<button class="bt grande" id="btTirarFoto">📷 Tirar foto</button>'}</div>
    <div id="diag"></div>
    <button class="bt prim grande" id="btGravarAb">Gravar abastecimento</button>
    <div class="versao">v${VERSAO}</div>`;
  const muda = () => { E.ab.mudou = JSON.stringify(r) !== E.ab.base; E.ab.confirmouAvisos = false; };
  ligarParteComb(r, muda);
  ['btTirarFoto', 'btTirarFoto2'].forEach(id => { const b = $('#' + id); if (b) b.onclick = ev => { ev.preventDefault(); $('#arqFoto').click(); }; });
  $('#btGravarAb').onclick = gravarAbast;
}
function diagnosticoAbast(ab) {
  const B = [], A = [], c = ab.r.combustivel, u = ab.eq.ultimo_hor_comb;
  const dt = diagnosticoData(); if (dt) B.push(dt);
  if (!c.abasteceu) B.push('Escolha “Abasteceu” ou “Não abasteceu”.');
  if (c.abasteceu === 'SIM') c.itens.forEach((x, i) => {
    const q = c.itens.length > 1 ? ` (${i + 1}º)` : '';
    if (!x.tipo) B.push('Escolha o tipo de combustível' + q + '.');
    if (!(numBR(x.litros) > 0)) B.push('Preencha os litros' + q + '.');
    if (ab.eq.galao) return;
    if (x.horimetro === '' || x.horimetro == null) A.push('Sem horímetro/km' + q + ': o relatório não calcula o consumo.');
    else if (u && numBR(x.horimetro) < u.h) A.push(`Horímetro/km menor que o último abastecimento (${String(u.h).replace('.', ',')} em ${br(u.data)})${q}.`);
  });
  if (c.abasteceu === 'NÃO' && (!c.motivo || c.motivo === 'OUTRO')) B.push(c.motivo === 'OUTRO' ? 'Escreva o motivo (OUTRO).' : 'Escolha o motivo de não ter abastecido.');
  return { B, A };
}
async function gravarAbast() {
  const ab = E.ab, r = ab.r, { B, A } = diagnosticoAbast(ab), box = $('#diag');
  if (B.length || (A.length && !ab.confirmouAvisos)) {
    box.innerHTML = B.map(m => `<div class="alerta BLOQUEIA">⛔ ${esc(m)}</div>`).join('') + A.map(m => `<div class="alerta ATENCAO">⚠ ${esc(m)}</div>`).join('')
      + (!B.length ? '<p class="mini">Confira os avisos. Se estiver certo, toque em Gravar de novo.</p>' : '');
    ab.confirmouAvisos = !B.length; box.scrollIntoView({ behavior: 'smooth', block: 'center' }); return;
  }
  const c = r.combustivel;
  const reg = { rid: r.rid, data: r.data, id: r.id, versao_app: VERSAO, substituir: !!(r.substituir || ab.erro),
    combustivel: c.abasteceu === 'SIM' ? { abasteceu: 'SIM', itens: c.itens.map(x => ({ tipo: x.tipo, litros: numBR(x.litros), horimetro: x.horimetro === '' || x.horimetro == null ? '' : numBR(x.horimetro) })), motivo: '' }
      : { abasteceu: 'NÃO', itens: [], motivo: c.motivo },
    manter_foto: !ab.foto && !!r.foto_antiga, foto: ab.foto || undefined };
  for (const x of E.filaAb.filter(x => x.data === reg.data && x.id === reg.id)) await BD.apagar('filaab', x.rid);
  E.filaAb = E.filaAb.filter(x => !(x.data === reg.data && x.id === reg.id));
  E.filaAb.push(reg); await BD.gravar('filaab', reg, reg.rid);
  const volta = ab.de; E.ab = null;
  mostrarDesfazerAb(reg); agendarEnvio();
  aviso(`${reg.id}: abastecimento guardado`, 2000); ir(volta === 'apontar' ? 'hoje' : 'abast');
}
function mostrarDesfazerAb(reg) {
  const v = document.querySelector('.desfazer'); if (v) v.remove();
  const el = document.createElement('div'); el.className = 'desfazer';
  el.innerHTML = `<span>${esc(reg.id)} abastecimento</span><button>Desfazer</button>`; document.body.appendChild(el);
  const t = setTimeout(() => el.remove(), ESPERA_ENVIO);
  el.querySelector('button').onclick = async () => { clearTimeout(t); el.remove();
    if (E.filaAb.some(x => x.rid === reg.rid)) { E.filaAb = E.filaAb.filter(x => x.rid !== reg.rid); await BD.apagar('filaab', reg.rid); }
    aviso('Desfeito', 1500); desenhar(); };
}
function marcarAbastecido(r, res) {
  if (!E.dados || E.dados.data !== r.data) return;
  const eq = E.dados.equipamentos.find(x => x.id === r.id) || (E.dados.galao && E.dados.galao.id === r.id ? E.dados.galao : null); if (!eq) return;
  eq.comb_dia = Object.assign({}, r.combustivel, { por: E.usuario.nome, rid: r.rid, foto: res.foto || (r.manter_foto && eq.comb_dia ? eq.comb_dia.foto : '') });
  BD.gravar('dados', E.dados, E.dados.data);
}

/* folha do dia: igual à de papel, só com as máquinas abastecidas. PDF pela nuvem (compartilhar no WhatsApp) ou Imprimir. */
function linhasFolha() {
  const d = E.dados && E.dados.data === E.data ? E.dados : null; if (!d) return [];
  const L = [];
  d.equipamentos.forEach(e => { const c = combDe(e); if (!c || c.abasteceu !== 'SIM') return;
    c.itens.forEach(x => L.push({ maquina: e.maquina, placa: e.placa, ident: identEq(e), empresa: e.empresa, horimetro: x.horimetro, litros: numBR(x.litros), tipo: x.tipo, fila: !!c.fila })); });
  return L.sort((a, b) => String(a.maquina).localeCompare(String(b.maquina)));
}
function telaFolha() {
  $('#titulo').textContent = 'Folha do abastecimento'; $('#subtitulo').textContent = br(E.data);
  const L = linhasFolha(), C = cfg(), naFila = E.filaAb.filter(x => x.data === E.data).length;
  const tot = {}; L.forEach(l => { tot[l.tipo] = (tot[l.tipo] || 0) + l.litros; });
  const n1 = v => String(Math.round(v * 10) / 10).replace('.', ',');
  $('#tela').innerHTML = `
    <div class="card sem-print">
      <label class="campo" for="inConf">Conferente (sai na folha)</label><input type="text" id="inConf" maxlength="80" value="${esc(E.conferente)}" placeholder="nome de quem confere">
      ${naFila ? `<div class="alerta ATENCAO">${naFila} abastecimento(s) ainda na fila: o PDF da nuvem sai depois que subirem (o app envia antes).</div>` : ''}
      <div class="linha" style="margin-top:8px"><button class="bt prim" id="btPdf">📤 Enviar PDF</button><button class="bt" id="btImp">🖨 Imprimir</button></div>
      <p class="mini">“Enviar PDF” abre o WhatsApp/e-mail do celular com o arquivo. “Imprimir” também deixa “Salvar como PDF”. O galão reserva não entra na folha.</p></div>
    <div class="folha-ab">
      <div class="fa-cab"><div class="fa-tit">${esc(C.titulo_folha || 'ABASTECIMENTO MÁQUINAS E EQUIPAMENTOS')}<br><small>${esc(C.obra_folha || '')}</small></div><div class="fa-data">Data: <b>${br(E.data)}</b></div></div>
      <table class="fa-tab"><thead><tr><th>MÁQUINA</th><th>PLACA / PATRIMÔNIO</th><th>IDENTIFICAÇÃO</th><th>EMPRESA</th><th>HORÍMETRO</th><th>LITROS</th></tr></thead>
      <tbody>${L.map(l => `<tr><td>${esc(l.maquina)}</td><td class="c">${esc(l.placa)}</td><td class="c">${esc(l.ident)}</td><td class="c">${esc(l.empresa)}</td>
        <td class="n">${l.horimetro === '' || l.horimetro == null ? '' : n1(numBR(l.horimetro))}</td><td class="n">${n1(l.litros)}${l.tipo !== C.tipos_comb[0] ? ' (' + esc(l.tipo) + ')' : ''}</td></tr>`).join('')
        || '<tr><td colspan="6" class="c">Nenhum abastecimento lançado neste dia.</td></tr>'}
      ${Object.entries(tot).map(([t, l]) => `<tr class="tot"><td colspan="4" class="semb"></td><td>TOTAL${Object.keys(tot).length > 1 || t !== C.tipos_comb[0] ? ' ' + esc(t) : ''}:</td><td class="n">${n1(l)}</td></tr>`).join('')}</tbody></table>
      <p class="fa-conf">Conferente: ${E.conferente ? '<b>' + esc(E.conferente) + '</b>' : '______________________________________'}</p></div>`;
  $('#inConf').onchange = ev => { E.conferente = ev.target.value.trim().toUpperCase(); BD.gravar('cfg', E.conferente, 'conferente'); telaFolha(); };
  $('#btImp').onclick = () => { const t = document.title; document.title = 'Abastecimento_' + br(E.data).replace(/\//g, '-'); window.print(); setTimeout(() => { document.title = t; }, 1500); };
  $('#btPdf').onclick = enviarFolhaPdf;
}
async function enviarFolhaPdf() {
  const bt = $('#btPdf'); bt.disabled = true; bt.textContent = 'Gerando o PDF…';
  try {
    if (E.filaAb.some(x => x.data === E.data)) { await enviarFila(); if (E.filaAb.some(x => x.data === E.data)) throw new Error('ainda há abastecimento na fila (sem internet?)'); }
    const j = await nuvem('folha', { sessao: sessao(), data: E.data, conferente: E.conferente }, 120000);
    const bytes = Uint8Array.from(atob(j.pdf), ch => ch.charCodeAt(0));
    const arq = new File([bytes], j.nome, { type: 'application/pdf' });
    if (navigator.canShare && navigator.canShare({ files: [arq] })) {
      try { await navigator.share({ files: [arq], title: j.nome, text: `Abastecimento ${br(E.data)} – ${j.n} lançamento(s)` }); }
      catch (e) { if (e && e.name !== 'AbortError') throw e; }
    } else {
      const a = document.createElement('a'); a.href = URL.createObjectURL(arq); a.download = j.nome; document.body.appendChild(a); a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); aviso('PDF baixado: ' + j.nome, 3000);
    }
  } catch (e) { aviso('Não gerou o PDF: ' + e.message, 5000); }
  finally { const b = $('#btPdf'); if (b) { b.disabled = false; b.textContent = '📤 Enviar PDF'; } }
}

/* ------------------------------------------------------------------ relatório (ADMIN): semana / quinzena → PDF pelo "Imprimir › Salvar como PDF" */
const somaDiasISO = (iso, n) => { const d = new Date(iso + 'T12:00'); d.setDate(d.getDate() + n); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const segundaDe = iso => somaDiasISO(iso, -((new Date(iso + 'T12:00').getDay() + 6) % 7));
const fimDoMes = iso => { const y = +iso.slice(0, 4), m = +iso.slice(5, 7); return iso.slice(0, 8) + String(new Date(y, m, 0).getDate()).padStart(2, '0'); };
function periodoRel(tipo) {
  const h = hojeISO(), dia = +h.slice(8, 10);
  if (tipo === 'sem_atual') return { tipo, de: segundaDe(h), ate: h, nome: 'Semana atual' };
  if (tipo === 'qz_atual') return dia <= 15 ? { tipo, de: h.slice(0, 8) + '01', ate: h.slice(0, 8) + '15', nome: '1ª quinzena' } : { tipo, de: h.slice(0, 8) + '16', ate: fimDoMes(h), nome: '2ª quinzena' };
  if (tipo === 'qz_ant') { if (dia > 15) return { tipo, de: h.slice(0, 8) + '01', ate: h.slice(0, 8) + '15', nome: '1ª quinzena' };
    const fimAnt = somaDiasISO(h.slice(0, 8) + '01', -1); return { tipo, de: fimAnt.slice(0, 8) + '16', ate: fimAnt, nome: '2ª quinzena' }; }
  const de = somaDiasISO(segundaDe(h), -7); return { tipo: 'sem_passada', de, ate: somaDiasISO(de, 6), nome: 'Semana' };
}
async function lerRelatorio() {
  const R = E.rel; R.lendo = true; R.erro = ''; R.dados = null; telaRelatorio();
  try { R.dados = await nuvem('relatorio', { sessao: sessao(), inicio: R.de, fim: R.ate }, 120000); }
  catch (e) { R.erro = e.message; }
  finally { R.lendo = false; if (E.tela === 'relatorio') telaRelatorio(); }
}
function telaRelatorio() {
  if (E.usuario?.perfil !== 'ADMIN') { ir('inicio'); return; }
  if (!E.rel) { E.rel = periodoRel('sem_passada'); setTimeout(lerRelatorio, 0); }
  const R = E.rel;
  $('#titulo').textContent = 'Relatório'; $('#subtitulo').textContent = `${R.nome} · ${br(R.de)} a ${br(R.ate)}`;
  $('#tela').innerHTML = `<div class="card sem-print">
      <div class="chips">${[['sem_passada', 'Semana passada'], ['sem_atual', 'Esta semana'], ['qz_atual', 'Quinzena atual'], ['qz_ant', 'Quinzena anterior']]
        .map(([v, t]) => `<button data-per="${v}" class="${R.tipo === v ? 'on' : ''}">${t}</button>`).join('')}</div>
      <div class="linha"><div><label class="campo">De</label><input type="date" id="inRDe" value="${R.de}"></div><div><label class="campo">Até</label><input type="date" id="inRAte" value="${R.ate}"></div></div>
      <button class="bt" id="btRGerar" style="margin-top:6px">${R.lendo ? 'Lendo a planilha…' : '↻ Gerar'}</button>
      ${R.dados ? '<button class="bt prim grande" id="btRPdf" style="margin-top:8px">🖨 Baixar PDF</button><p class="mini">No celular: Imprimir › “Salvar como PDF”.</p>' : ''}
      ${R.erro ? `<div class="alerta BLOQUEIA">Não gerou: ${esc(R.erro)}</div>` : ''}</div>
    ${R.dados ? relHtml(R.dados, R) : ''}`;
  document.querySelectorAll('[data-per]').forEach(b => b.onclick = () => { E.rel = periodoRel(b.dataset.per); lerRelatorio(); });
  $('#btRGerar').onclick = () => { const de = $('#inRDe').value, ate = $('#inRAte').value;
    if (!de || !ate || ate < de) { aviso('Período inválido.', 3000); return; }
    Object.assign(R, { tipo: 'livre', nome: 'Período', de, ate }); lerRelatorio(); };
  const pdf = $('#btRPdf'); if (pdf) pdf.onclick = () => { const t = document.title;
    document.title = `Relatorio_Equipamentos_${br(R.dados.inicio).replace(/\//g, '-')}_a_${br(R.dados.fim).replace(/\//g, '-')}`;
    window.print(); setTimeout(() => { document.title = t; }, 1500); };
}
function relCalc(d) {
  const L = d.linhas, lim = d.dias_parte_quinzenal || cfg().dias_parte_quinzenal;
  const faltaAp = L.filter(x => !x.apontada).sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id, 'pt', { numeric: true }));
  const req = L.filter(x => x.apontada && x.situacao !== 'AUSENTE' && !x.quinzenal);
  const faltaParte = req.filter(x => x.parte !== 'SIM').sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id, 'pt', { numeric: true }));
  const quinz = d.quinzenais.map(q => {
    let st, cls;
    if (q.ultima && q.dias <= lim) { st = 'OK'; cls = 'r-ok'; }
    else if (!q.ultima && q.dias !== '' && q.dias <= lim) { st = `AGUARDANDO (mobilizado há ${q.dias} dia(s))`; cls = 'r-aviso'; }
    else { st = q.ultima ? `PENDENTE – ${q.dias} dias sem parte` : 'PENDENTE – nenhuma parte registrada'; cls = 'r-erro'; }
    return Object.assign({}, q, { st, cls });
  });
  const sim = d.combustivel.filter(x => x.abasteceu === 'SIM' && x.litros > 0);
  const grupos = {};
  sim.forEach(x => { const k = x.id + '|' + x.tipo; (grupos[k] = grupos[k] || { id: x.id, maquina: x.maquina, empresa: x.empresa, tipo: x.tipo, itens: [] }).itens.push(x); });
  const porEq = Object.values(grupos).map(g => {
    const it = g.itens.slice().sort((a, b) => a.data.localeCompare(b.data) || (+a.horimetro || 0) - (+b.horimetro || 0));
    const litros = it.reduce((a, x) => a + x.litros, 0);
    const comH = it.map((x, i) => ({ i, h: x.horimetro })).filter(x => x.h !== '' && x.h != null);
    let consumo = null, hIni = '', hFim = '';
    if (comH.length) { hIni = comH[0].h; hFim = comH[comH.length - 1].h; }
    if (comH.length >= 2 && hFim > hIni) consumo = it.slice(comH[0].i + 1, comH[comH.length - 1].i + 1).reduce((a, x) => a + x.litros, 0) / (hFim - hIni);
    return Object.assign(g, { n: it.length, litros, hIni, hFim, consumo, dias: [...new Set(it.map(x => x.data))].length });
  }).sort((a, b) => a.id.localeCompare(b.id, 'pt', { numeric: true }) || a.tipo.localeCompare(b.tipo));
  const porTipo = {}; sim.forEach(x => { porTipo[x.tipo] = (porTipo[x.tipo] || 0) + x.litros; });
  const nao = d.combustivel.filter(x => x.abasteceu === 'NÃO').sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id, 'pt', { numeric: true }));
  return { L, faltaAp, req, faltaParte, quinz, sim, porEq, porTipo, nao, lim };
}
function relHtml(d, R) {
  const c = relCalc(d);
  const tab = (cab, linhas, vazio) => linhas.length ? `<table class="rel-tab"><thead><tr>${cab.map(x => `<th>${x}</th>`).join('')}</tr></thead><tbody>${linhas.join('')}</tbody></table>`
    : `<p class="rel-ok">✓ ${vazio}</p>`;
  const num = n => (Math.round(n * 10) / 10).toLocaleString('pt-BR');
  const pend = c.quinz.filter(q => q.cls === 'r-erro').length;
  return `<div class="rel">
    <div class="rel-cab"><div><b>Equipamentos 1312 – Relatório ${esc(R.nome.toLowerCase())}</b><br>${br(d.inicio)} a ${br(d.fim)}</div>
      <div class="rel-ger">Gerado em ${esc(d.gerado_em)}<br>por ${esc(E.usuario.nome)}</div></div>
    <div class="rel-resumo">
      <div><b>${c.L.length - c.faltaAp.length}</b> de ${c.L.length}<span>apontamentos feitos</span></div>
      <div class="${c.faltaAp.length ? 'r-erro' : 'r-ok'}"><b>${c.faltaAp.length}</b><span>apontamentos faltando</span></div>
      <div class="${c.faltaParte.length ? 'r-erro' : 'r-ok'}"><b>${c.faltaParte.length}</b> de ${c.req.length}<span>partes diárias faltando</span></div>
      <div class="${pend ? 'r-erro' : 'r-ok'}"><b>${pend}</b><span>partes quinzenais pendentes</span></div>
      <div><b>${Object.keys(c.porTipo).length ? Object.entries(c.porTipo).map(([t, l]) => `${num(l)} L`).join(' + ') : '0 L'}</b><span>${Object.keys(c.porTipo).length ? Object.keys(c.porTipo).map(esc).join(' + ') : 'combustível'}</span></div>
    </div>
    <h3 class="rel-sec">1. Parte diária faltando <span>(menos ${esc(cfg().parte_quinzenal.join(', '))}, que entrega a cada ${c.lim} dias)</span></h3>
    ${tab(['Data', 'ID', 'Máquina', 'Empresa', 'Encarregado / frente', 'Apontador', 'Parte'], c.faltaParte.map(x => `<tr><td class="nw">${br(x.data)}</td><td class="nw">${esc(x.id)}</td><td>${esc(x.maquina)}</td><td>${esc(x.empresa)}</td>
      <td>${esc(x.encarregado || '—')} · ${esc(x.frente || x.situacao)}</td><td>${esc(x.apontador)}</td><td class="nw ${x.parte === 'NÃO' ? 'r-erro' : 'r-aviso'}">${x.parte === 'NÃO' ? 'NÃO PEGOU' : 'NÃO INFORMADO'}</td></tr>`), 'Nenhuma parte diária faltando no período.')}
    <h3 class="rel-sec">2. Parte da quinzena – ${esc(cfg().parte_quinzenal.join(', '))} <span>(a cada ${c.lim} dias, situação em ${br(d.fim)})</span></h3>
    ${tab(['ID', 'Máquina', 'Empresa', 'Última parte recebida', 'Situação'], c.quinz.map(q => `<tr><td class="nw">${esc(q.id)}</td><td>${esc(q.maquina)}</td><td>${esc(q.empresa)}</td>
      <td>${q.ultima ? br(q.ultima) + ` (há ${q.dias} dia(s))` : '—'}</td><td class="${q.cls}">${esc(q.st)}</td></tr>`), 'Nenhum equipamento com entrega quinzenal no período.')}
    <h3 class="rel-sec">3. Apontamentos que faltaram</h3>
    ${tab(['Data', 'ID', 'Máquina', 'Empresa'], c.faltaAp.map(x => `<tr><td class="nw">${br(x.data)}</td><td class="nw">${esc(x.id)}</td><td>${esc(x.maquina)}</td><td>${esc(x.empresa)}</td></tr>`), 'Todos os equipamentos foram apontados.')}
    <h3 class="rel-sec">4. Combustível por equipamento <span>(só os abastecidos)</span></h3>
    ${tab(['ID', 'Máquina', 'Empresa', 'Tipo', 'Abast.', 'Dias', 'Litros', 'Horímetro/km (início → fim)', 'Consumo (L por h/km)'], c.porEq.map(g => `<tr><td class="nw">${esc(g.id)}</td><td>${esc(g.maquina)}</td><td>${esc(g.empresa)}</td>
      <td class="nw">${esc(g.tipo)}</td><td class="n">${g.n}</td><td class="n">${g.dias}</td><td class="n"><b>${num(g.litros)}</b></td><td class="nw">${g.hIni !== '' ? num(g.hIni) + ' → ' + num(g.hFim) : '—'}</td>
      <td class="n">${g.consumo != null ? num(g.consumo) : '—'}</td></tr>`).concat(Object.entries(c.porTipo).map(([t, l]) => `<tr class="tot"><td colspan="3">TOTAL</td><td>${esc(t)}</td><td class="n">${c.sim.filter(x => x.tipo === t).length}</td><td></td><td class="n"><b>${num(l)}</b></td><td colspan="2"></td></tr>`)), 'Nenhum abastecimento lançado no período.')}
    ${c.porEq.length ? '<p class="rel-nota">Consumo = litros abastecidos depois da 1ª leitura ÷ diferença do horímetro/km entre a 1ª e a última leitura do período. “—” = menos de 2 leituras.</p>' : ''}
    ${c.sim.length ? `<h3 class="rel-sec">5. Abastecimentos do período (dia a dia)</h3>
    ${tab(['Data', 'ID', 'Máquina', 'Tipo', 'Litros', 'Horímetro/km', 'Apontador'], c.sim.slice().sort((a, b) => a.data.localeCompare(b.data) || a.id.localeCompare(b.id, 'pt', { numeric: true })).map(x => `<tr><td class="nw">${br(x.data)}</td><td class="nw">${esc(x.id)}</td>
      <td>${esc(x.maquina)}</td><td class="nw">${esc(x.tipo)}</td><td class="n">${num(x.litros)}</td><td class="n">${x.horimetro !== '' ? num(x.horimetro) : '—'}</td><td>${esc(x.apontador)}</td></tr>`), '')}` : ''}
    <h3 class="rel-sec">${c.sim.length ? '6' : '5'}. Dias marcados sem abastecimento</h3>
    ${tab(['Data', 'ID', 'Máquina', 'Motivo', 'Apontador'], c.nao.map(x => `<tr><td class="nw">${br(x.data)}</td><td class="nw">${esc(x.id)}</td><td>${esc(x.maquina)}</td><td>${esc(x.motivo)}</td><td>${esc(x.apontador)}</td></tr>`), 'Nenhum dia marcado como “não abasteceu”.')}
    <div class="rel-rod">Fonte: planilha “Levantamento - Equipamentos” (APONTAMENTO, coluna PARTE DIÁRIA, e aba COMBUSTIVEL). App v${VERSAO}.</div>
  </div>`;
}

/* ------------------------------------------------------------------ início */
(async function iniciar() {
  try {
    E.aparelho = (await BD.ler('cfg', 'aparelho')) || ('CEL-' + Math.random().toString(36).slice(2, 8).toUpperCase());
    await BD.gravar('cfg', E.aparelho, 'aparelho');
    E.ordem = (await BD.ler('cfg', 'ordem')) || 'frente';
    E.usuario = (await BD.ler('cfg', 'usuario')) || null;
    E.fila = (await BD.todos('fila')) || [];
    E.filaAb = (await BD.todos('filaab')) || [];
    E.conferente = (await BD.ler('cfg', 'conferente')) || '';
    E.dados = (await BD.ler('dados', E.data)) || null;
  } catch (e) { aviso('Este navegador não guarda dados: use o Chrome.', 6000); }
  E.tela = sessaoLocalValida() ? (soAbast() ? 'abast' : 'inicio') : 'login';
  desenhar();
  if (sessao()) { buscarDados(); enviarFila(); }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { /* sem cache offline */ });
})();
window.addEventListener('online', () => enviarFila());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') enviarFila(); });
setInterval(() => { if (document.visibilityState === 'visible') enviarFila(); }, 120000);
