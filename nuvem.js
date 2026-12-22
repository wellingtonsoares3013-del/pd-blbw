/* NUVEM BLBW – conversa com o servidor do app BLBW (Google Apps Script próprio, pasta PRIVADA PDBLBW_NUVEM no Drive).
   Ligada quando o config.js tem nuvem_url. Sem nuvem_url, o app funciona como antes (arquivos pelo Compartilhar).
   - Entrar: o login Google do celular vai para a nuvem, que confere a autorização e devolve uma sessão até o fim do dia.
   - Listas: baixadas sozinhas ao abrir o app (se o PC gerou uma nova).
   - PD salva: vai sozinha para a nuvem (ENTRADA). Sem internet, fica na fila e sobe quando a internet voltar.
   - ADMIN: busca na nuvem as PDs de qualquer dia (histórico).
   A sessão fica só neste aparelho e NUNCA vai dentro dos arquivos da PD. */
'use strict';

const Nuvem = {
  ligada: () => !!(typeof CONFIG_LOGIN !== 'undefined' && CONFIG_LOGIN.nuvem_url),
  sessao: () => (E.usuario && E.usuario.sessao && E.usuario.sessao_expira > Date.now()) ? E.usuario.sessao : '',
  erro: '',          // último problema (mostrado na tela inicial)
  enviando: false,

  async chamar(acao, dados = {}, espera = 60000) {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), espera);
    let r;
    try {
      r = await fetch(CONFIG_LOGIN.nuvem_url, { method: 'POST', redirect: 'follow', credentials: 'omit', cache: 'no-store', signal: ctl.signal,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ acao, aparelho: E.aparelho || '', versao_app: VERSAO, ...dados }) });
    } catch (e) { throw erroNosso(navigator.onLine === false ? 'sem internet' : 'a nuvem não respondeu (internet fraca?)'); }
    finally { clearTimeout(t); }
    let j;
    try { j = await r.json(); } catch (e) { throw erroNosso('resposta estranha da nuvem – confira o endereço no config.js'); }
    if (!j.ok) {
      if (j.codigo === 'sessao' && E.usuario) { E.usuario.sessao = ''; await BD.gravar('cfg', E.usuario, 'usuario'); }
      throw Object.assign(erroNosso(j.erro || 'a nuvem recusou'), { codigo: j.codigo || '' });
    }
    return j;
  },

  /* listas novas? baixa e troca. Devolve true se trocou. */
  async baixarListas() {
    const j = await Nuvem.chamar('listas', { sessao: Nuvem.sessao(), desde: E.listas?.gerado_em || '' });
    if (j.igual || !j.listas) return false;
    if (j.listas.formato !== 'PD-BLBW-LISTAS') throw erroNosso('listas da nuvem em formato errado');
    await BD.gravar('cfg', j.listas, 'listas'); E.listas = j.listas; montarCadastro();
    await registrar('listas', { detalhe: 'nuvem: listas de ' + (j.listas.gerado_em || '') });
    return true;
  },

  /* envia o que estiver pendente: PDs salvas e ainda não enviadas (por dia) e depois as fotos, uma por vez */
  async enviarPendentes(mostrar = false) {
    if (!Nuvem.ligada() || !Nuvem.sessao() || Nuvem.enviando) return;   // 1.0.5: o ADMIN também lança e envia
    if (navigator.onLine === false) { if (mostrar) aviso('Sem internet: as PDs ficam guardadas e sobem quando a internet voltar.', 4000); return; }
    Nuvem.enviando = true; Nuvem.desenharEstado();
    let nPD = 0, nFoto = 0;
    try {
      const pend = E.pds.filter(p => p.status === 'salva' && !p.exportado_em);
      for (const data of [...new Set(pend.map(p => p.data))].sort()) {
        const pk = await montarExportacao(data, true);
        if (!pk) continue;
        await Nuvem.chamar('enviar', { sessao: Nuvem.sessao(), nome: pk.nome, conteudo: JSON.stringify(pk.conteudo) });
        const agora = new Date().toISOString();
        for (const p of pk.pds) {   // só marca se a PD não mudou durante o envio
          const atual = E.pds.find(x => x.id === p.id);
          if (atual && atual.status === 'salva' && atual.salvo_em === p.salvo_em) { atual.exportado_em = agora; await BD.gravar('pds', atual); nPD++;
            // a PD aberta na tela é uma cópia: marca nela também, senão o “Voltar” grava a cópia sem a marca e ela sobe de novo
            if (E.pd && E.pd.id === p.id && E.pd.salvo_em === p.salvo_em) E.pd.exportado_em = agora; }
        }
        for (const r of pk.registro) { r.exportado_em = agora; await BD.gravar('log', r); }
      }
      const salvas = new Map(E.pds.filter(p => p.status === 'salva').map(p => [p.id, p]));
      for (const f of (await BD.todos('fotos')) || []) {
        const p = salvas.get(f.pd);
        if (!p || f.exportada_em) continue;
        const pk = await pacoteFoto(p, f);
        await Nuvem.chamar('enviar', { sessao: Nuvem.sessao(), nome: pk.nome, conteudo: pk.conteudo }, 120000);
        f.exportada_em = new Date().toISOString(); await BD.gravar('fotos', f); nFoto++;
      }
      Nuvem.erro = '';
      if (mostrar || nPD || nFoto) aviso(nPD || nFoto ? `☁ Enviado para a nuvem: ${nPD} PD(s)${nFoto ? `, ${nFoto} foto(s)` : ''}` : '☁ Nada pendente: tudo já está na nuvem.', 3500);
    } catch (e) {
      Nuvem.erro = emPortugues(e, 'não consegui enviar');
      if (mostrar) aviso('Não enviou: ' + Nuvem.erro + '. Fica guardado no celular e tenta de novo sozinho.', 5000);
    } finally { Nuvem.enviando = false; Nuvem.desenharEstado(); }
  },

  pendentes: () => E.pds.filter(p => p.status === 'salva' && !p.exportado_em).length,

  /* faixa de situação na tela inicial do apontador */
  html() {
    if (!Nuvem.ligada() || !E.usuario) return '';
    const n = Nuvem.pendentes();
    let cls = 'OK', txt = '☁ Nuvem: tudo enviado.';
    if (Nuvem.enviando) { cls = 'ATENCAO'; txt = '☁ Enviando para a nuvem…'; }
    else if (!Nuvem.sessao()) { cls = 'BLOQUEIA'; txt = `☁ A entrada de hoje venceu${n ? ` (${n} PD(s) esperando)` : ''}: <a href="#" id="lnReentrar">entre de novo com o Google</a> para enviar.`; }
    else if (n) { cls = 'ATENCAO'; txt = `☁ ${n} PD(s) esperando envio${Nuvem.erro ? ' (' + esc(Nuvem.erro) + ')' : ''}. Sobe sozinho quando houver internet.`; }
    return `<div class="alerta ${cls}" id="nuvemEstado">${txt}</div>`;
  },
  desenharEstado() {
    const el = document.getElementById('nuvemEstado');
    if (el) { el.outerHTML = Nuvem.html() || '<div id="nuvemEstado"></div>'; Nuvem.ligarEstado(); }
  },
  ligarEstado() {
    const l = document.getElementById('lnReentrar');
    if (l) l.onclick = async ev => { ev.preventDefault(); E.usuario.entrou_em = ''; await BD.gravar('cfg', E.usuario, 'usuario'); desenhar(); };
  },

  /* ao abrir o app, ao voltar a internet, ao voltar para o app e a cada 3 minutos: listas novas + fila de envio */
  async sincronizar() {
    if (!Nuvem.ligada() || !Nuvem.sessao() || navigator.onLine === false) return;
    try { if (await Nuvem.baixarListas() && !['pd', 'impressao', 'rdo', 'confpd'].includes(E.tela)) { aviso('Listas atualizadas pela nuvem', 2500); desenhar(); } }
    catch (e) { Nuvem.erro = emPortugues(e, 'não consegui baixar as listas'); }
    await Nuvem.enviarPendentes();
    await Nuvem.buscarDecisoes();
  },

  /* BLBW: o OK (ou a devolução) do Planejamento para as PDs deste apontador */
  async buscarDecisoes() {
    if (!Nuvem.ligada() || !Nuvem.sessao() || ehAdmin() || navigator.onLine === false) return;
    try {
      const j = await Nuvem.chamar('minhas', { sessao: Nuvem.sessao() });
      const antes = JSON.stringify(E.decisoes || []), agora = JSON.stringify(j.decisoes || []);
      if (antes === agora) return;
      const novasDev = (j.decisoes || []).filter(d => d.decisao === 'DEVOLVIDA' && !(E.decisoes || []).some(x => x.em === d.em));
      E.decisoes = j.decisoes || []; await BD.gravar('cfg', E.decisoes, 'decisoes');
      if (novasDev.length) aviso(`↩ ${novasDev.length} PD(s) devolvida(s) pelo Planejamento: veja o motivo e corrija.`, 6000);
      if (!['pd', 'impressao', 'rdo'].includes(E.tela)) desenhar();
    } catch (e) { /* tenta de novo na próxima sincronização */ }
  },
};

window.addEventListener('online', () => Nuvem.sincronizar());
setInterval(() => { if (document.visibilityState === 'visible') Nuvem.sincronizar(); }, 180000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Nuvem.sincronizar(); });
