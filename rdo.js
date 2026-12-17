/* RDO – Relatório Diário de Obra com registro fotográfico.
   Layout do 1º modelo (v0.2.0): faixas azuis, cabeçalho com nº/data/folha, fundo de segurança e QR.
   NÃO é a Parte Diária: não vai para a planilha e não muda a impressão da PD (impressao.js).
   Usado pelo app (tela RDO) e pelo PC ("5 - Baixar PD e RDO de um dia"). */
'use strict';

const RDO = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const br = iso => iso ? iso.slice(0, 10).split('-').reverse().join('/') : '';
  const norm = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim().replace(/\s+/g, ' ');
  const hora = iso => { if (!iso) return ''; const d = new Date(iso); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
  const DIAS = ['DOMINGO', 'SEGUNDA-FEIRA', 'TERÇA-FEIRA', 'QUARTA-FEIRA', 'QUINTA-FEIRA', 'SEXTA-FEIRA', 'SÁBADO'];
  const HORAS = Array.from({ length: 24 }, (_, i) => (6 + i) % 24);
  const VAZIO = '—';

  /* alturas em mm (estimadas, com folga) para dividir em folhas sem cortar nada */
  const UTIL = 242;            // espaço útil da folha abaixo do cabeçalho, acima do rodapé
  const H_SEC = 6.5, H_LIN_TXT = 3.9, CH_LIN = 112, H_LIN_TAB = 4.6, H_FOTO = 84, H_ASS = 30;

  const qtd = n => `${n} (${Impressao.extenso(n)})`;
  const sec = t => `<div class="f-sec">${t}</div>`;
  const linhasDe = t => String(t || '').split('\n').reduce((s, l) => s + Math.max(1, Math.ceil(l.length / CH_LIN)), 0);

  /* quebra um texto em pedaços de até n linhas (respeita palavras) */
  function cortarTexto(t, n) {
    const pal = String(t).split(/(\s+)/); const out = []; let atual = '';
    for (const w of pal) {
      if (linhasDe(atual + w) > n && atual.trim()) { out.push(atual.trimEnd()); atual = w.trimStart(); }
      else atual += w;
    }
    if (atual.trim()) out.push(atual.trim());
    return out;
  }

  function cabecalho(p, folha, total) {
    const d = new Date(p.data + 'T12:00:00');
    return `<header class="f-cab">
      <div class="f-tit"><b>RDO – RELATÓRIO DIÁRIO DE OBRA</b><span>OBRA 1312 – ETE PARQUE NOVO MUNDO</span><small>ATIVIDADES E REGISTRO FOTOGRÁFICO</small></div>
      <table class="f-id"><tr><th>REF. PD</th><td>${esc(p.numero)} v${p.versao}</td></tr>
        <tr><th>DATA</th><td>${br(p.data)} – ${DIAS[d.getDay()]}</td></tr>
        <tr><th>FOLHA</th><td>${folha} DE ${total}</td></tr></table>
    </header>
    <table class="f-tab f-pessoas"><tr><th style="width:22%">ENCARREGADO</th><td>${esc(p.encarregado)}</td></tr>
      <tr><th>APONTADOR</th><td>${esc(p.apontador?.nome || VAZIO)}</td></tr></table>`;
  }

  /* ---- blocos: { h: altura mm, html, [dividir(espaco) -> [cabe, resto]] } */
  function blocoChuva(p) {
    const s = new Set(p.chuva || []);
    return { h: H_SEC + 10, html: sec(`CHUVA POR HORA (6h às 5h)${s.size ? ` – ${qtd(s.size)} HORA(S) COM CHUVA` : ' – SEM CHUVA'}`) +
      `<table class="f-tab f-chuva"><tr>${HORAS.map(h => `<th>${h}</th>`).join('')}</tr>
       <tr>${HORAS.map(h => `<td class="${s.has(h) ? 'sim' : ''}">${s.has(h) ? 'X' : VAZIO}</td>`).join('')}</tr></table>` };
  }

  function blocoFrentes(p) {
    return { h: H_SEC + H_LIN_TAB * (p.frentes.length + 1) + 2, html: sec('FRENTES DE SERVIÇO') +
      `<table class="f-tab"><tr><th style="width:5%">Nº</th><th>FRENTE</th><th style="width:9%">INÍCIO</th><th style="width:14%">ALMOÇO</th><th style="width:9%">TÉRMINO</th><th style="width:20%">PESSOAS</th></tr>
      ${p.frentes.map(f => `<tr><td class="c"><b>${f.n}</b></td><td>${esc(f.frente)}</td><td class="c">${f.inicio || VAZIO}</td>
        <td class="c">${f.almoco_inicio && f.almoco_fim ? f.almoco_inicio + ' – ' + f.almoco_fim : VAZIO}</td><td class="c">${f.termino || VAZIO}</td>
        <td>${qtd(p.equipe.filter(x => x.frente_n === f.n).length)}</td></tr>`).join('')}</table>` };
  }

  function blocoTexto(titulo, rotulo, texto, vazio, comTitulo = true) {
    const t = String(texto || '').trim() || vazio;
    const mk = (pedaco, cont) => (comTitulo || cont ? sec(titulo + (cont ? ' (continuação)' : '')) : '') +
      `<div class="f-ativ"><b>${esc(rotulo)}${cont ? ' (cont.)' : ''}:</b> ${esc(pedaco)}</div>`;
    const bloco = (txt, cont) => ({
      h: (comTitulo || cont ? H_SEC : 0) + 4 + H_LIN_TXT * linhasDe(rotulo + ': ' + txt), html: mk(txt, cont),
      dividir(espaco) {
        const n = Math.floor((espaco - H_SEC - 4) / H_LIN_TXT);
        if (n < 3) return null;
        const pedacos = cortarTexto(txt, n);
        if (pedacos.length < 2) return null;
        return [bloco(pedacos[0], cont), bloco(pedacos.slice(1).join(' '), true)];
      },
    });
    return bloco(t, false);
  }

  /* efetivo por frente e função (sem nomes: o RDO é relatório de atividades, a lista nominal está na PD) */
  function blocoEfetivo(p) {
    const linhas = [];
    p.frentes.forEach(f => {
      const cont = {};
      p.equipe.filter(x => x.frente_n === f.n).forEach(x => { const k = x.funcao || 'SEM FUNÇÃO'; cont[k] = (cont[k] || 0) + 1; });
      Object.keys(cont).sort().forEach(k => linhas.push([`${f.n} – ${f.frente}`, k, cont[k]]));
    });
    const pessoas = new Set(p.equipe.map(x => norm(x.nome))).size;
    const mk = (ls, cont, fim) => ({
      h: H_SEC + H_LIN_TAB * (ls.length + (fim ? 2 : 1)) + 2,
      html: sec('EFETIVO POR FRENTE E FUNÇÃO' + (cont ? ' (continuação)' : '')) +
        `<table class="f-tab"><tr><th>FRENTE</th><th style="width:40%">FUNÇÃO</th><th style="width:16%" class="c">QTD.</th></tr>
        ${ls.map(l => `<tr><td>${esc(l[0])}</td><td>${esc(l[1])}</td><td class="c">${l[2]}</td></tr>`).join('') || `<tr><td colspan="3" class="c">${VAZIO}</td></tr>`}
        ${fim ? `<tr><td colspan="2"><b>PESSOAS DIFERENTES NA PD</b></td><td class="c"><b>${qtd(pessoas)}</b></td></tr>` : ''}</table>`,
      dividir(espaco) {
        const n = Math.floor((espaco - H_SEC - 2) / H_LIN_TAB) - 1;
        if (n < 3 || n >= ls.length) return null;
        return [mk(ls.slice(0, n), cont, false), mk(ls.slice(n), true, fim)];
      },
    });
    return mk(linhas, false, true);
  }

  function blocoFotos(p, fotos, ini, primeira) {
    const fr = n => { const f = p.frentes.find(x => x.n === n); return f ? `F${n} – ${f.frente}` : ''; };
    const cel = (f, i) => {
      const outroDia = f.tirada_em && f.tirada_em.slice(0, 10) !== p.data;
      return `<td class="r-foto"><div class="r-img"><img src="${esc(f.src)}" alt="Foto ${ini + i}"></div>
        <div class="r-leg"><b>FOTO ${ini + i}</b>${fr(f.frente_n) ? ' · ' + esc(fr(f.frente_n)) : ''}<br>${esc(f.legenda || 'Sem legenda')}
        <span class="r-meta">${f.tirada_em ? (outroDia ? 'ATENÇÃO: FOTO DE ' : 'foto de ') + esc(hora(f.tirada_em)) : ''}${f.por ? ' · anexada por ' + esc(f.por) : ''}${f.sha ? ' · id ' + esc(f.sha.slice(0, 8)) : ''}</span></div></td>`;
    };
    return { h: (primeira ? H_SEC : 0) + H_FOTO, html: (primeira ? sec(`REGISTRO FOTOGRÁFICO – ${qtd(p._nFotos)} FOTO(S)`) : '') +
      `<table class="r-fotos"><tr>${fotos.map(cel).join('')}${fotos.length < 2 ? '<td class="r-foto vazio"></td>' : ''}</tr></table>` };
  }

  function blocoAssinaturas(p) {
    return { h: H_ASS, html: sec('ASSINATURAS') + `<table class="f-ass"><tr>
      <td><div class="linha-ass"></div>ENCARREGADO<br><b>${esc(p.encarregado)}</b></td>
      <td><div class="linha-ass"></div>APONTADOR<br><b>${esc(p.apontador?.nome || '')}</b></td></tr>
      <tr><td><div class="linha-ass"></div>MESTRE</td><td><div class="linha-ass"></div>ENGENHEIRO</td></tr></table>` };
  }

  function paginar(blocos) {
    const folhas = [[]]; let livre = UTIL;
    const fila = [...blocos];
    while (fila.length) {
      const b = fila.shift();
      const atual = folhas[folhas.length - 1];
      if (b.h <= livre) { atual.push(b.html); livre -= b.h; continue; }
      const partes = b.dividir && b.dividir(livre);
      if (partes) { fila.unshift(...partes); continue; }
      if (!atual.length) { atual.push(b.html); livre = 0; continue; }   // maior que uma folha inteira: vai sozinho
      folhas.push([]); livre = UTIL; fila.unshift(b);
    }
    return folhas;
  }

  /* p = PD salva; fotos = [{src, frente_n, legenda, tirada_em, por, sha}]; opts: url (QR), gerado_em, por, origem */
  function folhasRDO(p, fotos = [], { url = '', gerado_em, por, origem = '' } = {}) {
    p = { ...p, _nFotos: fotos.length };
    const ordem = [...fotos].sort((a, b) => (a.frente_n || 99) - (b.frente_n || 99) || String(a.tirada_em).localeCompare(String(b.tirada_em)));
    const blocos = [blocoChuva(p), blocoFrentes(p)];
    p.frentes.forEach((f, i) => blocos.push(blocoTexto('ATIVIDADES DO DIA', `${f.n} – ${f.frente}`, f.atividade, 'SEM DESCRIÇÃO DE ATIVIDADE', i === 0)));
    const oc = [...(p.paralisacoes || []).map(x => ['PARALISAÇÃO', x.frente_n, [x.classificacao, x.motivo].filter(Boolean).join(' – '), x.inicio, x.termino]),
                ...(p.horas_extras || []).map(x => ['HORA EXTRA', x.frente_n, x.justificativa || x.causa || '', x.inicio, x.termino])];
    if (oc.length) blocos.push({ h: H_SEC + H_LIN_TAB * (oc.length + 1) + 2, html: sec('PARALISAÇÕES E HORAS EXTRAS') +
      `<table class="f-tab"><tr><th style="width:14%">TIPO</th><th style="width:8%" class="c">FRENTE</th><th>MOTIVO / CAUSA</th><th style="width:9%" class="c">INÍCIO</th><th style="width:9%" class="c">TÉRMINO</th></tr>
      ${oc.map(o => `<tr><td>${o[0]}</td><td class="c">${o[1]}</td><td>${esc(o[2])}</td><td class="c">${o[3] || VAZIO}</td><td class="c">${o[4] || VAZIO}</td></tr>`).join('')}</table>` });
    blocos.push(blocoEfetivo(p));
    if (String(p.observacoes || '').trim()) blocos.push(blocoTexto('OBSERVAÇÕES', 'Obs.', p.observacoes, ''));
    if (!ordem.length) blocos.push({ h: H_SEC + 9, html: sec('REGISTRO FOTOGRÁFICO') + '<div class="f-vazio">SEM FOTOS ANEXADAS</div>' });
    for (let i = 0; i < ordem.length; i += 2) blocos.push(blocoFotos(p, ordem.slice(i, i + 2), i + 1, i === 0));
    blocos.push(blocoAssinaturas(p));

    const folhas = paginar(blocos);
    const total = folhas.length;
    const quando = gerado_em || new Date().toISOString();
    const gerado = hora(quando);
    const quem = por || p.apontador?.nome || '';
    const svgQR = url ? Impressao.qr(url) : '';
    const marca = { ...p, apontador: { nome: quem }, numero: 'RDO ' + p.numero };
    const base = 'r' + (p.numero + 'v' + p.versao + quando).replace(/[^A-Za-z0-9]/g, '');
    return folhas.map((corpo, i) => `<section class="folha rdo">${Impressao.fundo(marca, 1, gerado, base + 'f' + (i + 1))}
      <div class="f-conteudo">${cabecalho(p, i + 1, total)}${corpo.join('')}</div>
      <footer class="f-rod"><div class="f-rod-txt">RDO gerado ${origem ? esc(origem) + ' ' : ''}por <b>${esc(quem)}</b> em ${gerado} ·
        referente à <b>${esc(p.numero)} v${p.versao}</b> (código ${esc(p.codigo || '')}) · folha ${i + 1} de ${total}<br>
        <b>Relatório de atividades e fotos. Não substitui a Parte Diária e não é lançado na planilha.</b>
        Fotos reduzidas e sem localização (GPS) para proteger dados pessoais.</div>
        ${svgQR ? `<div class="f-qr">${svgQR}</div>` : ''}</footer></section>`).join('');
  }

  return { folhasRDO };
})();
