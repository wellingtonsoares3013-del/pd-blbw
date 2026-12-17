/* Impressão da Parte Diária – desenho IGUAL aos modelos da obra (DIÁRIA - GERAL, CANINDÉ, CARIOCA),
   com fundo de segurança, marca d'água, número, código e QR. Usado por app.js (Impressao.folhasPD).
   Sem internet: tudo é desenhado aqui (HTML + SVG). Medidas em pt, copiadas dos PDFs dos modelos. */
'use strict';

const Impressao = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const br = iso => iso ? iso.slice(0, 10).split('-').reverse().join('/') : '';
  const DIAS = ['DOMINGO', 'SEGUNDA-FEIRA', 'TERÇA-FEIRA', 'QUARTA-FEIRA', 'QUINTA-FEIRA', 'SEXTA-FEIRA', 'SÁBADO'];
  const HORAS = Array.from({ length: 24 }, (_, i) => (6 + i) % 24);           // 6..23, 0..5 (0 aparece como 24)

  /* linhas em branco de cada modelo (contadas nos PDFs). Se a PD tiver mais, a tabela cresce e passa para a folha seguinte. */
  const MODELOS = {
    GERAL:   { nome: 'DIÁRIA - GERAL',   frentes: 3, ativ: 14, equipe: 15, pesados: 6, leves: 10, paral: 3, he: 3, obs: 7 },
    CANINDE: { nome: 'DIÁRIA - CANINDÉ', frentes: 1, ativ: 12, equipe: 25, pesados: 5, leves: 5, paral: 3, he: 3, obs: 6 },
    CARIOCA: { nome: 'DIÁRIA - CARIOCA', frentes: 8, ativ: 10, equipe: 25, pesados: 3, leves: 3, paral: 3, he: 3, obs: 5 },
  };
  const norm = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
  function modeloDe(p, listas) {
    const m = listas?.modelos_pd || {};
    const k = m[p.encarregado] || Object.entries(m).find(([n]) => norm(n) === norm(p.encarregado))?.[1];
    if (k && MODELOS[norm(k)]) return norm(k);
    const n = p.frentes.length;
    return n <= 1 ? 'CANINDE' : n <= 3 ? 'GERAL' : 'CARIOCA';
  }

  /* número por extenso (0 a 999) – para a quantidade de pessoas não ser alterada à mão */
  function extenso(n) {
    const u = ['ZERO', 'UM', 'DOIS', 'TRÊS', 'QUATRO', 'CINCO', 'SEIS', 'SETE', 'OITO', 'NOVE', 'DEZ', 'ONZE', 'DOZE', 'TREZE', 'QUATORZE', 'QUINZE', 'DEZESSEIS', 'DEZESSETE', 'DEZOITO', 'DEZENOVE'];
    const d = ['', '', 'VINTE', 'TRINTA', 'QUARENTA', 'CINQUENTA', 'SESSENTA', 'SETENTA', 'OITENTA', 'NOVENTA'];
    const c = ['', 'CENTO', 'DUZENTOS', 'TREZENTOS', 'QUATROCENTOS', 'QUINHENTOS', 'SEISCENTOS', 'SETECENTOS', 'OITOCENTOS', 'NOVECENTOS'];
    if (n < 20) return u[n];
    if (n < 100) return d[Math.floor(n / 10)] + (n % 10 ? ' E ' + u[n % 10] : '');
    if (n === 100) return 'CEM';
    if (n < 1000) return c[Math.floor(n / 100)] + (n % 100 ? ' E ' + extenso(n % 100) : '');
    return String(n);
  }
  const qtd = n => `${n} (${extenso(n)})`;

  /* ------------------------------------------------------------ fundo de segurança */
  /* Fundo: só as ondas claras e o microtexto nas bordas. A marca "gerado por..." fica no RODAPÉ
     (pedido do Planejamento: sem texto diagonal no meio da folha). */
  function fundo(p, via, gerado, idPadrao) {
    const micro = esc('PARTE DIÁRIA BLBW OBRA 1312 · DOCUMENTO GERADO ELETRONICAMENTE · '.repeat(14));
    // ondas tipo cédula: 2 famílias de senoides num ladrilho que se repete pela folha
    const onda = (fase, amp, y0) => {
      let d = '';
      for (let x = 0; x <= 24; x += 1) d += `${x ? 'L' : 'M'}${x} ${(y0 + amp * Math.sin((x / 24) * 2 * Math.PI + fase)).toFixed(2)} `;
      return `<path d="${d}"/>`;
    };
    let ondas = '';
    for (let k = 0; k < 6; k++) ondas += onda(0, 1.6, k * 2 + 1) + onda(Math.PI, 1.6, k * 2 + 1);
    return `<svg class="seg" viewBox="0 0 210 297" preserveAspectRatio="none" aria-hidden="true">
      <defs><pattern id="${idPadrao}" width="24" height="12" patternUnits="userSpaceOnUse">
        <g fill="none" stroke="#b9c3cf" stroke-width="0.12">${ondas}</g></pattern></defs>
      <rect x="0" y="0" width="210" height="297" fill="url(#${idPadrao})"/>
      <text x="6" y="1.8" class="micro" textLength="198" lengthAdjust="spacingAndGlyphs">${micro}</text>
      <text x="6" y="296.2" class="micro" textLength="198" lengthAdjust="spacingAndGlyphs">${micro}</text>
    </svg>`;
  }

  function qr(url) {
    if (typeof qrcode !== 'function') return '';
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    return q.createSvgTag({ cellSize: 2, margin: 0, scalable: true });
  }

  /* ------------------------------------------------------------ medidas (pt) */
  const X0 = 21, X1 = 574;               // moldura do modelo
  const TOPO = 20, FUNDO = 806;          // área útil de cada folha (abaixo fica o rodapé de segurança)
  const RH = 19, TH = 13, GAP = 6;       // altura da linha, da barra de título e espaço entre blocos
  const CH_LINHA = 112;                  // caracteres por linha de texto (DESCRIÇÃO / OBSERVAÇÕES)

  const cel = (x0, x1, y, h, html, cls = '') =>
    `<div class="m-c ${cls}" style="left:${x0}pt;top:${y}pt;width:${x1 - x0}pt;height:${h}pt">${html}</div>`;

  /* quebra texto em linhas de até n caracteres, sem cortar palavra */
  function quebrar(t, n = CH_LINHA) {
    const out = [];
    String(t || '').split(/\r?\n/).forEach(par => {
      let l = '';
      par.split(/\s+/).filter(Boolean).forEach(w => {
        while (w.length > n) { if (l) { out.push(l); l = ''; } out.push(w.slice(0, n)); w = w.slice(n); }
        if (!l) l = w; else if ((l + ' ' + w).length <= n) l += ' ' + w; else { out.push(l); l = w; }
      });
      if (l) out.push(l);
    });
    return out;
  }

  /* ------------------------------------------------------------ blocos
     Cada bloco = lista de "linhas" de altura fixa. linha = { h, desenho(y) -> html }.
     'junto' = quantas linhas do começo não podem ficar sozinhas no pé da folha. */
  const barra = txt => ({ h: TH, desenho: y => cel(X0, X1, y, TH, txt, 'tit') });

  function blocoCabecalho(p) {
    const d = new Date(p.data + 'T12:00:00');
    return { junto: 1, linhas: [{ h: 20, desenho: y =>
      cel(X0, 82, y, 20, 'ENCARREGADO', 'tit') + cel(82, 389, y, 20, `<b>${esc(p.encarregado)}</b>`, 'val') +
      cel(389, 431, y, 20, 'DATA', 'tit') + cel(431, X1, y, 20, `<b>${br(p.data)}</b> – ${DIAS[d.getDay()]}`, 'val') }] };
  }

  function blocoChuva(p) {
    const set = new Set(p.chuva || []); const w = (X1 - 82) / 24;
    return { junto: 1, linhas: [{ h: 40, desenho: y =>
      cel(X0, 82, y, 40, 'CHUVA / HORAS', 'lab') +
      HORAS.map((h, i) => cel(82 + i * w, 82 + (i + 1) * w, y, 20, h === 0 ? 24 : h, 'hora')).join('') +
      (set.size ? HORAS.map((h, i) => cel(82 + i * w, 82 + (i + 1) * w, y + 20, 20, set.has(h) ? '<b>X</b>' : '', 'cen' + (set.has(h) ? ' chuva' : ''))).join('')
        : cel(82, X1, y + 20, 20, '<b>SEM CHUVA</b> – nenhuma hora com chuva neste dia', 'cen')) }] };
  }

  function blocoFrentes(p, M) {
    const n = Math.max(M.frentes, p.frentes.length);
    const linhas = [];
    for (let i = 0; i < n; i++) {
      const f = p.frentes[i];
      linhas.push({ h: RH, desenho: y =>
        cel(82, 102, y, RH, i + 1, 'num') +
        (f ? cel(102, 287, y, RH, `<b>${esc(f.frente)}</b>`, 'val') + cel(328, 431, y, RH, esc(f.inicio || '—'), 'cen') + cel(472, X1, y, RH, esc(f.termino || '—'), 'cen')
          : cel(102, 287, y, RH, '', 'anul') + cel(328, 431, y, RH, '', 'anul') + cel(472, X1, y, RH, '', 'anul')) });
    }
    // rótulos que ocupam a altura do bloco (desenhados por folha, ver 'rotulos')
    return { junto: Math.min(n, 3), linhas, rotulos: (y, h) =>
      cel(X0, 82, y, h, 'FRENTE DE<br>SERVIÇO', 'lab') + cel(287, 328, y, h, 'HORA DE<br>INÍCIO', 'lab') + cel(431, 472, y, h, 'HORA DE<br>TÉRMINO', 'lab') };
  }

  function blocoAtividades(p, M) {
    const linhas = [barra('ATIVIDADES DO DIA'),
      { h: 20, desenho: y => cel(X0, 82, y, 20, 'FRENTE', 'cab') + cel(82, X1, y, 20, 'DESCRIÇÃO', 'cab') }];
    let usadas = 0;
    p.frentes.forEach(f => {
      const ls = quebrar(f.atividade);
      if (!ls.length) ls.push('SEM DESCRIÇÃO DE ATIVIDADE');
      for (let k = 0; k < ls.length; k += 2) {
        const par = ls.slice(k, k + 2), primeira = k === 0;
        linhas.push({ h: RH, desenho: y => cel(X0, 82, y, RH, primeira ? `<b>${f.n}</b>` : `<span class="cont">${f.n} (cont.)</span>`, 'cen') +
          cel(82, X1, y, RH, par.map(esc).join('<br>'), 'txt') });
        usadas++;
      }
    });
    for (let i = usadas; i < M.ativ; i++) linhas.push({ h: RH, desenho: y => cel(X0, 82, y, RH, '', '') + cel(82, X1, y, RH, '', 'anul') });
    return { junto: 3, linhas };
  }

  /* tabela com colunas fixas; vazio = texto da 1ª linha em branco ("FIM DA LISTA..." / "SEM ...") */
  function blocoTabela(titulo, cols, dados, minimo, vazio) {
    // o total vai na barra de título; a linha "FIM DA LISTA" só entra se sobrar linha em branco no modelo
    const linhas = [barra(dados.length ? `${titulo} – ${vazio}` : titulo), { h: 20, desenho: y => cols.map(c => cel(c[0], c[1], y, 20, c[2], 'cab')).join('') }];
    const n = Math.max(minimo, dados.length);
    for (let i = 0; i < n; i++) {
      const d = dados[i];
      linhas.push({ h: RH, desenho: y => cel(cols[0][0], cols[0][1], y, RH, i + 1, 'num') + (d
        ? cols.slice(1).map((c, k) => cel(c[0], c[1], y, RH, esc(d[k] ?? '') || '—', c[3] || 'val')).join('')
        : (i === dados.length ? cel(cols[1][0], X1, y, RH, `<b>${vazio}</b>`, 'cen fim') : cel(cols[1][0], X1, y, RH, '', 'anul'))) });
    }
    return { junto: 3, linhas };
  }

  function blocoPeriodo(titulo, rotuloPeriodo, dados, minimo, vazio) {
    const linhas = [barra(titulo), { h: 20, desenho: y => cel(X0, 50, y, 20, '#', 'cab') + cel(50, 82, y, 20, 'FRENTE', 'cab') +
      cel(82, 287, y, 20, 'MOTIVO', 'cab') + cel(287, X1, y, 20, rotuloPeriodo, 'cab') }];
    const n = Math.max(minimo, dados.length);
    for (let i = 0; i < n; i++) {
      const d = dados[i];
      linhas.push({ h: RH, periodo: true, desenho: y => cel(X0, 50, y, RH, i + 1, 'num') + (d
        ? cel(50, 82, y, RH, esc(d[0]), 'cen') + cel(82, 287, y, RH, esc(d[1]) || '—', 'val pq') + cel(328, 431, y, RH, esc(d[2]) || '—', 'cen') + cel(472, X1, y, RH, esc(d[3]) || '—', 'cen')
        : i === dados.length ? cel(50, 287, y, RH, `<b>${vazio}</b>`, 'cen fim') + cel(328, 431, y, RH, '', 'anul') + cel(472, X1, y, RH, '', 'anul')
          : cel(50, 287, y, RH, '', 'anul') + cel(328, 431, y, RH, '', 'anul') + cel(472, X1, y, RH, '', 'anul')) });
    }
    return { junto: 3, linhas, rotulos: (y, h) => cel(287, 328, y, h, 'HORA DE<br>INÍCIO', 'lab') + cel(431, 472, y, h, 'HORA DE<br>TÉRMINO', 'lab'),
      soLinhasPeriodo: true };
  }

  function blocoObs(p, M) {
    const ls = quebrar(p.observacoes);
    const linhas = [barra('OBSERVAÇÕES / OUTROS')];
    const rows = [];
    for (let k = 0; k < ls.length; k += 2) rows.push(ls.slice(k, k + 2));
    if (!rows.length) rows.push(['<b>SEM OBSERVAÇÕES</b>']);
    rows.forEach((par, i) => linhas.push({ h: RH, desenho: y => cel(X0, X1, y, RH, i === 0 && !ls.length ? par[0] : par.map(esc).join('<br>'), 'txt') }));
    for (let i = rows.length; i < M.obs; i++) linhas.push({ h: RH, desenho: y => cel(X0, X1, y, RH, '', 'anul') });
    return { junto: 2, linhas };
  }

  function blocoAssinaturas(p) {
    const ass = (x0, x1, txt, nome) => `<div class="m-ass" style="left:${x0}pt;width:${x1 - x0}pt">${txt}${nome ? `<br><b>${esc(nome)}</b>` : ''}</div>`;
    return { junto: 2, linhas: [barra('ASSINATURAS'), { h: 34, desenho: y => cel(X0, X1, y, 34, '', 'moldura') +
      `<div class="m-assl" style="top:${y + 17}pt">${ass(50, 164, 'ENCARREGADO', p.encarregado)}${ass(185, 288, 'APONTADOR', p.apontador?.nome)}${ass(308, 411, 'MESTRE')}${ass(431, 534, 'ENGENHEIRO')}</div>` }] };
  }

  /* ------------------------------------------------------------ paginação */
  function paginar(blocos) {
    const folhas = [[]]; let y = TOPO;
    blocos.forEach((b, bi) => {
      if (bi) y += GAP;
      const hJunto = b.linhas.slice(0, b.junto || 1).reduce((s, l) => s + l.h, 0);
      if (y + hJunto > FUNDO && folhas[folhas.length - 1].length) { folhas.push([]); y = TOPO; }
      let seg = null;   // pedaço do bloco nesta folha (para os rótulos que ocupam várias linhas)
      const fecha = () => { if (seg && b.rotulos && seg.h) folhas[folhas.length - 1].push(b.rotulos(seg.y, seg.h)); seg = null; };
      b.linhas.forEach(l => {
        if (y + l.h > FUNDO) { fecha(); folhas.push([]); y = TOPO; }
        if (b.rotulos && (!b.soLinhasPeriodo || l.periodo)) { if (!seg) seg = { y, h: 0 }; seg.h += l.h; }
        folhas[folhas.length - 1].push(l.desenho(y)); y += l.h;
      });
      fecha();
    });
    return folhas;
  }

  function rodape(p, folha, total, gerado, svgQR, modelo, via = 1) {
    const v = via > 1 ? `<b class="m-via">${via}ª VIA</b> · ` : '';
    return `<div class="m-topo"><span>PARTE DIÁRIA · BLBW (TERCEIRIZADA) · OBRA 1312 – ETE PARQUE NOVO MUNDO · modelo ${esc(MODELOS[modelo].nome)}</span>
        <span>${v}<b>${esc(p.numero)} v${p.versao}</b> · FOLHA ${folha} DE ${total}</span></div>
      <footer class="m-rod">
      <div class="m-rod-txt">${v}Gerado pelo App PD BLBW por <b>${esc(p.apontador?.nome || '')}</b> em ${gerado} ·
        <b>${esc(p.numero)} v${p.versao}</b> · código de conferência <b>${esc(p.codigo)}</b> · <b>folha ${folha} de ${total}</b><br>
        <b>Documento gerado eletronicamente. Rasuras, emendas ou corretivo invalidam esta folha.</b>
        Para conferir: leia o QR code (tela “Verificar PD”) ou confira o código no relatório do PC.</div>
      <div class="m-qr">${svgQR}</div></footer>`;
  }

  /* ------------------------------------------------------------ montagem das folhas */
  function folhasPD(p, { url, listas } = {}) {
    const imp = p.impressoes[p.impressoes.length - 1] || { via: 1, quando: new Date().toISOString() };
    const via = imp.via || 1;
    const dg = new Date(imp.quando);
    const gerado = dg.toLocaleDateString('pt-BR') + ' ' + dg.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
    const modelo = modeloDe(p, listas), M = MODELOS[modelo];
    const equipe = [...p.equipe].sort((a, b) => a.frente_n - b.frente_n || a.nome.localeCompare(b.nome));
    const nPessoas = new Set(equipe.map(x => norm(x.nome))).size;

    const blocos = [
      blocoCabecalho(p), blocoChuva(p), blocoFrentes(p, M), blocoAtividades(p, M),
      blocoTabela('EQUIPE', [[X0, 50, '#'], [50, 82, 'FRENTE', 'cen'], [82, 143, 'MATRICULA', 'cen'], [143, 348, 'NOME', 'val b'], [348, 492, 'FUNÇÃO'], [492, X1, 'OBSERVAÇÃO', 'pq']],
        equipe.map(x => [x.frente_n, x.matricula, x.nome + (x.pendente_cadastro ? ' (PENDENTE DE CADASTRO)' : ''), x.funcao, x.obs]), M.equipe,
        `${qtd(equipe.length)} LINHA(S), ${qtd(nPessoas)} PESSOA(S) – FIM DA LISTA. NENHUM NOME PODE SER ACRESCENTADO À MÃO`),
      blocoTabela('EQUIPAMENTOS PESADOS', [[X0, 50, '#'], [50, 82, 'FRENTE', 'cen'], [82, 143, 'CÓDIGO', 'cen'], [143, 246, 'MÁQUINA'], [246, 369, 'EMPRESA'], [369, 471, 'MODELO'], [471, X1, 'OBSERVAÇÃO', 'pq']],
        (p.pesados || []).map(e => [e.frente_n, e.codigo, e.maquina, e.empresa, e.modelo, e.obs]), M.pesados,
        (p.pesados || []).length ? `${qtd(p.pesados.length)} EQUIPAMENTO(S) – FIM DA LISTA` : 'SEM EQUIPAMENTO PESADO'),
      blocoTabela('EQUIPAMENTOS PEQUENOS', [[X0, 50, '#'], [50, 82, 'FRENTE', 'cen'], [82, 143, 'CÓDIGO', 'cen'], [143, 246, 'MÁQUINA'], [246, 369, 'EMPRESA'], [369, 471, 'QUANTIDADE', 'cen'], [471, X1, 'OBSERVAÇÃO', 'pq']],
        (p.leves || []).map(e => [e.frente_n, e.codigo, e.maquina, e.empresa, qtd(+e.quantidade || 1), e.obs]), M.leves,
        (p.leves || []).length ? `${qtd(p.leves.length)} LINHA(S) – FIM DA LISTA` : 'SEM EQUIPAMENTO PEQUENO'),
      blocoPeriodo('PARALISAÇÕES / INTERFÊRENCIAS', 'PERÍODO DA PARALISAÇÃO',
        (p.paralisacoes || []).map(x => [x.frente_n, [x.classificacao, x.motivo].filter(Boolean).join(' – '), x.inicio, x.termino]), M.paral, 'SEM PARALISAÇÃO'),
      blocoPeriodo('HORAS EXTRAS', 'PERÍODO DA HORA EXTRA',
        (p.horas_extras || []).map(x => [x.frente_n, x.justificativa || x.causa, x.inicio, x.termino]), M.he, 'SEM HORA EXTRA'),
      blocoObs(p, M), blocoAssinaturas(p),
    ];
    const folhas = paginar(blocos);
    const total = folhas.length;
    const svgQR = qr(url);
    const base = 'g' + (p.numero + 'v' + p.versao + 'i' + via).replace(/[^A-Za-z0-9]/g, '');
    return folhas.map((conteudo, i) => `<section class="folha modelo">${fundo(p, via, gerado, base + 'f' + (i + 1))}
      <div class="m-pag">${conteudo.join('')}</div>${rodape(p, i + 1, total, gerado, svgQR, modelo, via)}</section>`).join('');
  }

  return { folhasPD, extenso, MODELOS, modeloDe, fundo, qr };   // fundo e qr também usados pelo RDO (rdo.js)
})();
