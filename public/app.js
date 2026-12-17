'use strict';

// ---------- utilitários ----------

const $ = (s, el = document) => el.querySelector(s);
const main = $('#main');
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

async function api(method, url, body) {
  const r = await fetch('/api' + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && url !== '/login') {
    telaLogin();
    throw new Error(d.erro || 'Sessão expirada.');
  }
  if (!r.ok) throw new Error(d.erro || 'Falha na requisição.');
  return d;
}

function toast(msg, erro = false) {
  const el = document.createElement('div');
  el.className = 'toast' + (erro ? ' err' : '');
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => el.remove(), erro ? 5000 : 2800);
}

const pad = (n) => String(n).padStart(2, '0');
function mesAtual() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function hojeStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function somarMes(mes, delta) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}
function rotuloMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(a, m - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}
const diaSemana = (data) => new Date(data + 'T12:00:00').getDay();

function duracao(inicio, fim) {
  const min = (s) => s.split(':').reduce((h, m) => h * 60 + Number(m));
  const d = (min(fim) - min(inicio) + 1440) % 1440 || 1440;
  return `${Math.floor(d / 60)}h${d % 60 ? pad(d % 60) : ''}`;
}

const PADROES = {
  '5x2': '5x2 (seg a sex)',
  '6x1': '6x1 (folga domingo)',
  '12x36': '12x36 (dia sim, dia não)',
  livre: 'Livre (manual)',
};
const ORDEM_PADRAO = Object.keys(PADROES);
const AUSENCIAS = {
  FOLGA: { sigla: 'F', nome: 'Folga', cls: 'folga' },
  FERIAS: { sigla: 'FE', nome: 'Férias', cls: 'ferias' },
  FERIAS_PJ: { sigla: 'FE', nome: 'Férias', cls: 'ferias' },
  ATESTADO: { sigla: 'AT', nome: 'Atestado', cls: 'atestado' },
};

// ---------- estado ----------

function lerPreferencia(chave, padrao) {
  try {
    return localStorage.getItem(chave) || padrao;
  } catch {
    return padrao;
  }
}
function salvarPreferencia(chave, v) {
  try {
    localStorage.setItem(chave, v);
  } catch {}
}

const state = {
  usuario: null, // colaborador logado ({ id, nome, email, senhaPadrao })
  torres: [],
  turnos: [],
  mesas: [],
  contratos: [],
  colaboradores: [],
  mes: mesAtual(),
  filtro: { busca: '' },
  filtrosEscala: {}, // filtros por coluna da escala, estilo Excel (chave → Set de valores permitidos)
  // Agrupamento "Mesa": um bucket de filtro por quadro (chave = id da mesa, ou 'sem'), independente do
  // filtro acima — cada mesa filtra as próprias colunas sem afetar as outras.
  filtrosMesa: {},
  // '' = Geral (todas as mesas); id da mesa (string) ou 'sem' = só aquele quadro.
  mesaSelecionada: '',
  // 'turno' | 'fds' | 'mesa' (o agrupamento por torre foi removido; preferência antiga vira 'turno').
  agrupar: ['fds', 'mesa'].includes(lerPreferencia('agrupar', 'turno')) ? lerPreferencia('agrupar', 'turno') : 'turno',
  // Colunas Torre…Escala recolhidas na escala; no celular começa recolhido (só Nome), sem mexer na preferência
  // de quem já escolheu antes nesse navegador. O botão ◂/▸ continua liberando as colunas quando quiser.
  detalhesRecolhidos:
    lerPreferencia('detalhesRecolhidos', window.matchMedia?.('(max-width: 760px)')?.matches ? '1' : '0') === '1',
  // Colunas de informação escondidas pela engrenagem da escala (chaves de COLUNAS_INFO).
  colunasOcultas: new Set(lerPreferencia('colunasOcultas', '').split(',').filter(Boolean)),
  // Série do pincel Sobreaviso (configurável, guardada no navegador). 1 dia = lançamento pontual.
  serieSA: lerPreferencia('serieSA', lerPreferencia('horasSA', '8')),
  // Pincel "Padrão de trabalho": período + padrão semanal (seg..dom), configurado no ⚙ e guardado no navegador.
  padraoTrabIni: lerPreferencia('padraoTrabIni', ''),
  padraoTrabFim: lerPreferencia('padraoTrabFim', ''),
  padraoTrabCiclo: lerPreferencia('padraoTrabCiclo', 'T,T,T,T,T,F,F'),
  // 'semana' (TC): ciclo alinhado ao dia da semana, entre "De" e "Até". 'serie' (TP): ciclo corrido a partir
  // do dia clicado na escala, sem olhar o dia da semana, até a "Data limite".
  padraoTrabModo: lerPreferencia('padraoTrabModo', 'semana'),
  // Ligado: dias já marcados como Férias (manual ou PJ) ficam como estão; o padrão pula esses dias.
  padraoTrabIgnorarFerias: lerPreferencia('padraoTrabIgnorarFerias', '0') === '1',
  filtroColab: { busca: '' },
  filtrosColab: {}, // filtros por coluna da tela de colaboradores (chave → Set de valores permitidos)
  selecionados: new Set(), // ids marcados na lista de colaboradores
  editando: false, // tabela de colaboradores em modo edição
  rascunho: new Map(), // id → campos alterados ainda não salvos
  ultimoSelecionado: null,
  ordemColab: { campo: '', dir: 1 }, // ordenação da tabela de colaboradores (chave de COLUNAS_COLAB; '' = por nome)
  escala: null,
  escalaEditando: false, // trava a escala por padrão; "Editar" libera, "Salvar" trava de novo
  pincel: null, // valor aplicado direto ao clicar/arrastar nas células
  eePincel: null, // 'TRABALHO'|'FOLGA'|'FERIAS'|'' (limpar), aplicado direto ao clicar/arrastar nas células da Escala Extraordinária
  filtrosEscalaExtra: {}, // filtro por coluna da Escala Extraordinária (hoje só "torre"), estilo Excel
  periodosExtra: [], // períodos (data_inicio/data_fim) das escalas extraordinárias do mês aberto, pra marcar a Escala normal
  bancoHoras: null, // lançamentos do banco de horas (carregado ao abrir a tela)
  bhSaldos: null, // saldos iniciais mensais do banco de horas ({ colaborador_id, mes, saldo_inicial })
  filtroBH: { busca: '' },
  filtrosBH: {}, // filtros de coluna (torre, turno) da tabela do Banco de Horas
  filtroFPJ: { busca: '' },
  filtrosFPJ: {}, // filtros de coluna (torre, turno) da tabela de Férias PJ
};

const porId = (lista, id) => lista.find((x) => x.id === id);
// Torres dos colaboradores; os sobreavisos avulsos (SRE, Produção…) ficam só no bloco Sobreaviso.
const torresReais = () => state.torres.filter((t) => !t.so_sobreaviso);

// Colunas de informação da escala (além do Nome, que é fixo) que podem ser escondidas pela engrenagem.
// px = largura na tela; xl = largura no Excel.
const COLUNAS_INFO = [
  { k: 'torre', nome: 'Torre', px: 54, xl: 8 },
  { k: 'turno', nome: 'Turno', px: 56, xl: 8 },
  { k: 'mesa', nome: 'Mesa', px: 64, xl: 10 },
  { k: 'contrato', nome: 'Contrato', px: 72, xl: 11 },
  { k: 'horario', nome: 'Horário', px: 104, xl: 15 },
  { k: 'horario_fds', nome: 'Horário FDS', px: 104, xl: 15 },
  { k: 'escala', nome: 'Escala', px: 56, xl: 9 },
  { k: 'equipe', nome: 'Equipe', px: 56, xl: 9 },
];
// Mínimo de pessoas em serviço num sábado/domingo; abaixo disso a linha "Em serviço" mostra "!!!".
const MINIMO_FDS = 2;

async function carregarBase() {
  [state.torres, state.turnos, state.mesas, state.contratos, state.colaboradores] = await Promise.all([
    api('GET', '/torres'),
    api('GET', '/turnos'),
    api('GET', '/mesas'),
    api('GET', '/contratos'),
    api('GET', '/colaboradores'),
  ]);
}

// ---------- tags ----------

function tagTorre(t, extra = '') {
  if (!t) return '';
  return `<span class="tag ${t.ativo ? '' : 'off'} ${extra}" style="--c:${esc(t.cor)}" title="${esc(t.nome)}">${esc(t.codigo)}</span>`;
}
function tagTurno(t) {
  if (!t) return '';
  return `<span class="tag ${t.ativo ? '' : 'off'}" style="--c:${esc(t.cor)}" title="${esc(t.nome)} · ${t.inicio} às ${t.fim}">${esc(t.codigo)}</span>`;
}
const tagSobreaviso = (t) => (t ? tagTorre(t, 'sa') : '');
const tagMesa = (m) => (m ? tagTorre(m, 'mesa') : '');
// Mesa agora é multivalor (tags): um colaborador pode ter várias.
const nomesMesas = (c) => (c.mesa_ids || []).map((id) => porId(state.mesas, id)?.codigo).filter(Boolean);
const tagsMesas = (c) => (c.mesa_ids || []).map((id) => tagMesa(porId(state.mesas, id))).join(' ') || '<span class="muted">—</span>';
const tagContrato = (x) => (x ? tagTorre(x, 'contrato') : '');

// Opções de select: itens ativos + o valor atual mesmo que esteja inativo.
function opcoes(lista, atual, rotulo, vazio) {
  const itens = lista.filter((x) => x.ativo || x.id === atual);
  return (
    (vazio !== undefined ? `<option value="">${esc(vazio)}</option>` : '') +
    itens.map((x) => `<option value="${x.id}" ${x.id === atual ? 'selected' : ''}>${esc(rotulo(x))}</option>`).join('')
  );
}

// ---------- dialog ----------

const dialog = $('#dialog');
const dialogForm = $('#dialog-form');

function abrirDialog({ titulo, corpo, confirmar = 'Salvar', onSubmit, aoAbrir }) {
  dialog.classList.remove('larga'); // só o diálogo do Banco de Horas usa a versão larga
  dialogForm.innerHTML = `
    <header><h2>${esc(titulo)}</h2></header>
    <div class="body">${corpo}<p class="form-error"></p></div>
    <footer>
      <button type="button" data-cancel>Cancelar</button>
      <button type="submit" class="primary">${esc(confirmar)}</button>
    </footer>`;
  dialogForm.onsubmit = async (e) => {
    e.preventDefault();
    const btn = dialogForm.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await onSubmit(dialogForm);
      dialog.close();
    } catch (err) {
      $('.form-error', dialogForm).textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  };
  $('[data-cancel]', dialogForm).onclick = () => dialog.close();
  dialog.showModal();
  aoAbrir?.(dialogForm);
  dialogForm.querySelector('input:not([type=checkbox]):not([type=color]), select')?.focus();
}

const valor = (form, nome) => form.elements[nome]?.value ?? '';
const marcado = (form, nome) => !!form.elements[nome]?.checked;

// ---------- popover ----------

const popover = $('#popover');
let popoverHandler = null;

function abrirPopover(ancora, html, onEscolha) {
  popover.innerHTML = html;
  popover.hidden = false;
  popoverHandler = onEscolha;
  const r = ancora.getBoundingClientRect();
  const p = popover.getBoundingClientRect();
  let top = r.bottom + 4;
  if (top + p.height > innerHeight - 8) top = Math.max(8, r.top - p.height - 4);
  const left = Math.min(Math.max(8, r.left), innerWidth - p.width - 8);
  popover.style.top = top + 'px';
  popover.style.left = left + 'px';
}
function fecharPopover() {
  popover.hidden = true;
  popoverHandler = null;
}
popover.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b || !popoverHandler) return;
  const fn = popoverHandler;
  fecharPopover();
  fn(b.dataset.v);
});
document.addEventListener('mousedown', (e) => {
  if (!popover.hidden && !popover.contains(e.target) && !e.target.closest('td.cell, td.sa-cell')) fecharPopover();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  fecharFiltro();
  fecharPopover();
  if (state.pincel !== null) {
    state.pincel = null;
    limparPrevia();
    renderLegenda();
  }
  if (state.eePincel !== null) {
    state.eePincel = null;
    const wrap = $('#grid');
    if (wrap && state.agrupar === 'extra') renderGradeExtra(wrap);
  }
});
addEventListener('resize', fecharPopover);

// ---------- roteamento ----------

const VIEWS = {
  dashboard: viewDashboard,
  escala: viewEscala,
  colaboradores: viewColaboradores,
  'banco-horas': viewBancoHoras,
  'ferias-pj': viewFeriasPj,
  cadastros: () => viewCadastros(),
  // Endereços antigos de cada cadastro: abrem a tela Cadastros já no bloco.
  torres: () => viewCadastros('torres'),
  turnos: () => viewCadastros('turnos'),
  mesas: () => viewCadastros('mesas'),
  contratos: () => viewCadastros('contratos'),
  sobreaviso: () => viewCadastros('sobreaviso'),
};
const NAV_DA_VIEW = { torres: 'cadastros', turnos: 'cadastros', mesas: 'cadastros', contratos: 'cadastros', sobreaviso: 'cadastros' };

function rota() {
  if (!state.usuario) return telaLogin();
  if (state.editando && location.hash !== '#colaboradores') {
    if (state.rascunho.size && !confirm('Descartar as alterações não salvas dos colaboradores?')) {
      history.replaceState(null, '', '#colaboradores');
      return;
    }
    state.editando = false;
    state.rascunho.clear();
  }
  const nome = location.hash.slice(1);
  let view = VIEWS[nome] ? nome : 'escala';
  // Colaboradores, Banco de Horas e Férias PJ são só para admins.
  if ((view === 'colaboradores' || view === 'banco-horas' || view === 'ferias-pj') && !state.usuario.admin) {
    view = 'escala';
    history.replaceState(null, '', '#escala');
  }
  const nav = NAV_DA_VIEW[view] || view;
  document.querySelectorAll('nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === nav));
  fecharPopover();
  state.pincel = null;
  state.eePincel = null;
  VIEWS[view]();
}
addEventListener('hashchange', rota);
addEventListener('beforeunload', (e) => {
  if (state.rascunho.size) e.preventDefault();
});

// =====================================================================
// ESCALA
// =====================================================================

function viewEscala() {
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Escala de Equipe</h1><p id="escala-sub">${esc(textoSubEscala())}</p></div>
      <div class="head-actions" id="acoes-escala"></div>
    </div>
    <div class="kpi-row" id="kpis-escala"></div>
    <div class="toolbar">
      <div class="month-nav">
        <button class="icon" id="mes-ant" title="Mês anterior">‹</button>
        <strong id="mes-label">${esc(rotuloMes(state.mes))}</strong>
        <button class="icon" id="mes-prox" title="Próximo mês">›</button>
        <button id="mes-hoje">Hoje</button>
      </div>
      <button class="ghost" id="toolbar-toggle" aria-expanded="false">☰ Mais opções</button>
      <div class="toolbar-extra" id="toolbar-extra">
        <button class="ghost" id="limpar-filtros-escala" title="Remover os filtros das colunas" hidden>✕ Limpar filtros</button>
        <button class="ghost" id="ordem-padrao" title="Voltar as linhas para a ordem automática (torre/turno e nome)" hidden>↺ Ordem padrão</button>
        <span class="spacer"></span>
        <div class="agrupar-wrap">
          <label class="field-inline" for="agrupar">Agrupar por
            <select id="agrupar">
              <option value="turno" ${state.agrupar === 'turno' ? 'selected' : ''}>Turno</option>
              <option value="fds" ${state.agrupar === 'fds' ? 'selected' : ''}>Fim de semana</option>
              <option value="mesa" ${state.agrupar === 'mesa' ? 'selected' : ''}>Mesa</option>
            </select>
          </label>
          <select id="mesa-filtro" ${state.agrupar === 'mesa' ? '' : 'hidden'} title="Mostrar só uma mesa, ou Geral (todas)">
            <option value="" ${state.mesaSelecionada === '' ? 'selected' : ''}>Geral (todas as mesas)</option>
            ${[...state.mesas]
              .sort((a, b) => a.ordem - b.ordem || a.codigo.localeCompare(b.codigo))
              .map((m) => `<option value="${m.id}" ${state.mesaSelecionada === String(m.id) ? 'selected' : ''}>${esc(m.nome ? `${m.codigo} — ${m.nome}` : m.codigo)}</option>`)
              .join('')}
            <option value="sem" ${state.mesaSelecionada === 'sem' ? 'selected' : ''}>Sem mesa</option>
          </select>
          <button class="ghost extra ${state.agrupar === 'extra' ? 'active' : ''}" id="btn-extra" title="Escala Extraordinária: montada à parte em Cadastros, não mexe na escala normal">Extraordinária</button>
        </div>
        <button class="icon" id="cfg-colunas" title="Escolher as colunas exibidas" aria-label="Escolher as colunas exibidas">⚙</button>
        <button class="icon" id="btn-excel" title="Exportar Excel" aria-label="Exportar Excel">📩</button>
        ${state.usuario?.admin ? '<button class="icon" id="btn-folgas-planejadas" title="Folgas e compensações agendadas pelo Banco de Horas neste mês" aria-label="Folgas planejadas">🏝️</button>' : ''}
      </div>
    </div>
    <div class="legend" id="legenda"></div>
    <div class="card grid-wrap" id="grid"><div class="empty">Carregando…</div></div>`;

  $('#mes-ant').onclick = () => trocarMes(somarMes(state.mes, -1));
  $('#mes-prox').onclick = () => trocarMes(somarMes(state.mes, 1));
  $('#mes-hoje').onclick = () => trocarMes(mesAtual());
  $('#toolbar-toggle').onclick = (e) => {
    const aberta = $('#toolbar-extra').classList.toggle('aberta');
    e.currentTarget.textContent = aberta ? '✕ Fechar opções' : '☰ Mais opções';
    e.currentTarget.setAttribute('aria-expanded', String(aberta));
  };
  $('#ordem-padrao').onclick = async () => {
    if (!confirm('Voltar todas as linhas da escala para a ordem automática? A ordem definida arrastando será perdida.')) return;
    try {
      await api('DELETE', '/escala/ordem');
      state.colaboradores.forEach((c) => (c.ordem_escala = null));
      renderGrade();
      toast('Ordem padrão restaurada.');
    } catch (err) {
      toast(err.message, true);
    }
  };
  $('#cfg-colunas').onclick = (e) => abrirColunas(e.currentTarget);
  $('#limpar-filtros-escala').onclick = () => {
    state.filtrosEscala = {};
    renderGrade();
  };
  const mudarAgrupar = async (novo) => {
    if (novo === state.agrupar) return;
    state.agrupar = novo;
    salvarPreferencia('agrupar', state.agrupar);
    $('#mesa-filtro').hidden = state.agrupar !== 'mesa';
    state.mesaSelecionada = '';
    if (state.agrupar === 'extra') {
      try {
        await carregarEscalaExtraDoMes();
      } catch (err) {
        toast(err.message, true);
      }
    }
    renderLegenda();
    renderGrade();
  };
  $('#agrupar').onchange = (e) => mudarAgrupar(e.target.value);
  $('#btn-extra').onclick = () => mudarAgrupar(state.agrupar === 'extra' ? 'turno' : 'extra');
  $('#mesa-filtro').onchange = (e) => {
    state.mesaSelecionada = e.target.value;
    renderGrade();
  };

  renderAcoesEscala();
  renderLegenda();
  ligarEventosGrade();
  carregarEscala();
}

const textoSubEscala = () =>
  podeEditarEscala()
    ? 'Clique numa célula para definir o turno, ou escolha um pincel na legenda e arraste.'
    : state.usuario?.admin
      ? 'Somente leitura. Clique em Editar para liberar alterações.'
      : 'Somente leitura: apenas administradores editam a escala.';

// Botão "Editar" (libera a escala) / "Salvar" (trava de novo) — só pra admins; cada ação já grava na hora,
// então "Salvar" só fecha o modo de edição e tira o pincel ativo.
function renderAcoesEscala() {
  const el = $('#acoes-escala');
  if (!el || !state.usuario?.admin) return;
  const sub = $('#escala-sub');
  if (sub) sub.textContent = textoSubEscala();
  el.innerHTML = state.escalaEditando
    ? `<button class="primary" id="escala-salvar">✓ Salvar</button>`
    : `<button id="escala-editar">✎ Editar</button>`;
  const editar = $('#escala-editar', el);
  if (editar) {
    editar.onclick = () => {
      state.escalaEditando = true;
      renderAcoesEscala();
      renderLegenda();
      renderGrade();
    };
  }
  const salvar = $('#escala-salvar', el);
  if (salvar) {
    salvar.onclick = () => {
      state.escalaEditando = false;
      state.pincel = null;
      state.eePincel = null;
      limparPrevia();
      renderAcoesEscala();
      renderLegenda();
      renderGrade();
      toast('Escala travada.');
    };
  }
}

async function trocarMes(mes) {
  state.mes = mes;
  $('#mes-label').textContent = rotuloMes(mes);
  await carregarEscala();
}

async function carregarEscala() {
  $('#btn-excel').onclick = () => (state.agrupar === 'extra' ? exportarExcelExtra() : exportarExcel());
  const btnFolgas = $('#btn-folgas-planejadas');
  if (btnFolgas) btnFolgas.onclick = exportarFolgasPlanejadas;
  try {
    state.escala = await api('GET', `/escala?mes=${state.mes}`);
    await carregarPeriodosExtraDoMes();
    // Cartões completos (roster) sempre carregados, não só na aba Extraordinária: a Escala normal precisa
    // saber quem está escalado em cada período pra destacar as células que serão substituídas.
    await carregarEscalaExtraDoMes();
    renderGrade();
  } catch (e) {
    toast(e.message, true);
  }
}

// Períodos das escalas extraordinárias que cruzam o mês aberto (leve, só pra marcar os dias na Escala
// normal — carregado sempre, independente da aba ativa).
async function carregarPeriodosExtraDoMes() {
  const inicioMes = `${state.mes}-01`;
  const fimMes = `${state.mes}-31`; // comparação lexicográfica; "31" serve de teto mesmo em mês mais curto
  state.periodosExtra = (await api('GET', '/escalas-extraordinarias')).filter((e) => e.data_inicio <= fimMes && e.data_fim >= inicioMes);
}

// Escala Extraordinária: os cartões completos (turnos/pessoas/células já resolvidos) dos períodos acima.
async function carregarEscalaExtraDoMes() {
  state.escalasExtraDoMes = await Promise.all(state.periodosExtra.map((e) => api('GET', `/escalas-extraordinarias/${e.id}`)));
}

// Filtros por coluna (vale para as três tabelas da escala e para o Excel). `filtros` pode ser o global
// (state.filtrosEscala) ou o bucket de um quadro de Mesa (state.filtrosMesa[chave]).
function passaFiltroEscala(c, ignorar, filtros = state.filtrosEscala) {
  return passaFiltros(c, COLUNAS_ESCALA, filtros, ignorar);
}

// Colaborador aparece na escala entre o Mês início na escala e o Mês fim. Com Mês fim, aparece até ele
// mesmo desativado; sem Mês fim, só enquanto estiver ativo.
const ativoNoMes = (c, mes) =>
  (!c.mes_inicio_escala || c.mes_inicio_escala <= mes) && (c.mes_fim ? mes <= c.mes_fim : !!c.ativo);
const naEscalaNoMes = (c, mes) => !!c.na_escala && ativoNoMes(c, mes);

function colaboradoresVisiveis() {
  // "Mesa": o filtro de coluna é por quadro (mesasComGrupos aplica).
  if (state.agrupar === 'mesa') return state.colaboradores.filter((c) => naEscalaNoMes(c, state.mes));
  return state.colaboradores.filter((c) => naEscalaNoMes(c, state.mes) && passaFiltroEscala(c));
}

// ----- Exportar Excel: mesma visualização da tela (grupos, filtros, cores, 12x36 e sobreaviso) -----

// Mesmas cores da grade da escala (tema claro).
const XL = {
  cabecalho: { bold: true, color: '#FFFFFF', bg: '#1F3B64', wrap: true },
  grupo: { bold: true, color: '#FFFFFF', bg: '#A3A3A3' },
  trabalho: { bg: '#C6EFCE', color: '#0B5A1C' },
  folga: { bg: '#E6A5A5' },
  folgaBanco: { bg: '#DDD3F7', color: '#4C1D95' }, // folga financiada pelo banco de horas (roxa)
  ferias: { bg: '#BDD7EE', color: '#1F3B64', bold: true },
  atestado: { bg: '#FFE699', color: '#7A5B00', bold: true },
  sobreavisoExtra: { bg: '#F5DD8A', color: '#5C4600' }, // mesma cor de .ee-sobreaviso (grade da Extraordinária)
  feriadoExtra: { bg: '#F3B480', color: '#5C2E00' }, // mesma cor de .ee-feriado
  fimDeSemana: { bg: '#F3F4F8' },
  semSobreaviso: { bg: '#F4C7C7' },
  ausente: { bg: '#E5E7EB' },
  total: { bold: true, color: '#2563EB' },
};

function exportarExcel() {
  if (!state.escala) return;
  const { dias, celulas } = state.escala;
  const cel = new Map(celulas.map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const colabs = colaboradoresVisiveis();
  const fimDeSemana = (d) => [0, 6].includes(diaSemana(d));
  // Colunas de informação: Nome + as que não foram escondidas na engrenagem (mesma visão da tela).
  const mostrar = [true, ...COLUNAS_INFO.map((c) => !state.colunasOcultas.has(c.k))];
  const so = (lista) => lista.filter((_, i) => mostrar[i]);
  const INFO = mostrar.filter(Boolean).length;
  const largura = INFO + dias.length;
  const linhas = [];
  const mesclar = [];

  const vazioDoDia = (d) => ({ v: '', e: fimDeSemana(d) ? XL.fimDeSemana : {} });
  // Linha de grupo: título mesclado na largura toda (ou só no bloco de informações, se vier `diasCel`).
  const linhaGrupo = (titulo, diasCel) => {
    mesclar.push({ linha: linhas.length, de: 0, ate: diasCel ? INFO - 1 : largura - 1 });
    const bloco = Array.from({ length: INFO - 1 }, () => ({ v: '', e: XL.grupo }));
    const resto = diasCel || Array.from({ length: dias.length }, () => ({ v: '', e: XL.grupo }));
    linhas.push({ altura: 20, celulas: [{ v: titulo.toUpperCase(), e: { ...XL.grupo, align: 'left' } }, ...bloco, ...resto] });
  };
  const infoColaborador = (c, escala, horario) => {
    const torre = porId(state.torres, c.torre_id);
    const turno = porId(state.turnos, c.turno_id);
    const contrato = porId(state.contratos, c.contrato_id);
    return so([
      { v: c.nome.toUpperCase(), e: { bold: true, align: 'left' } },
      { v: torre?.codigo || '' },
      { v: turno?.codigo || '' },
      { v: nomesMesas(c).join(', ') },
      { v: contrato?.codigo || '' },
      { v: horario ?? horarioDoTurno(turno) },
      { v: textoFds(c) },
      escala || { v: (turno?.padrao || '').toUpperCase() },
    ]);
  };
  const celulaDia = (x, d, c) => {
    if (!x) return { v: '', e: XL.folga }; // sem lançamento = folga
    if (x.tipo === 'TURNO') return { v: textoPlanilha(x, c), e: XL.trabalho };
    if (x.tipo === 'FOLGA') return { v: '', e: XL.folga };
    if (x.tipo === 'FOLGA_BANCO') return { v: '', e: XL.folgaBanco };
    return { v: AUSENCIAS[x.tipo].nome.toUpperCase(), e: x.tipo === 'FERIAS' || x.tipo === 'FERIAS_PJ' ? XL.ferias : XL.atestado };
  };

  const cabecalho = (ultima) =>
    linhas.push({
      altura: 30,
      celulas: [
        ...so(['NOME', 'TORRE', 'TURNO', 'MESA', 'CONTRATO', 'HORÁRIO', 'HORÁRIO FDS', ultima]).map((v, i) => ({ v, e: { ...XL.cabecalho, align: i ? 'center' : 'left' } })),
        ...dias.map((d) => ({ v: `${SEMANA_ABREV[diaSemana(d)]}\n${d.slice(8)}/${d.slice(5, 7)}`, e: XL.cabecalho })),
      ],
    });
  const tituloBloco = (texto) => {
    linhas.push({ altura: 12, celulas: [] });
    linhas.push({ altura: 22, celulas: [{ v: texto, e: { bold: true, size: 13, align: 'left' } }] });
  };
  // Grupos + linha "Em serviço" (contando só os colaboradores do bloco, sem repetir id).
  const blocoEscala = (grupos, membros) => {
    for (const { titulo, grupo } of grupos) {
      linhaGrupo(`${titulo} (${grupo.length})`);
      for (const c of grupo) {
        linhas.push({ celulas: [...infoColaborador(c), ...dias.map((d) => celulaDia(cel.get(`${c.id}|${d}`), d, c))] });
      }
    }
    const membrosUnicos = [...new Map(membros.map((c) => [c.id, c])).values()];
    mesclar.push({ linha: linhas.length, de: 0, ate: INFO - 1 });
    linhas.push({
      celulas: [
        { v: 'EM SERVIÇO', e: { bold: true, align: 'left' } },
        ...Array.from({ length: INFO - 1 }, () => ({ v: '' })),
        ...dias.map((d) => {
          const n = membrosUnicos.filter((c) => cel.get(`${c.id}|${d}`)?.tipo === 'TURNO').length;
          const fds = fimDeSemana(d);
          return { v: fds && n < MINIMO_FDS ? `${n} !!!` : n, e: { bold: true, ...(fds ? XL.fimDeSemana : {}) } };
        }),
      ],
    });
  };

  // Escala principal (mesmo agrupamento e filtros da tela) e, abaixo, o 12x36.
  const principais = colabs.filter((c) => !eh12x36(c));
  const revezamento = colabs.filter(eh12x36);
  if (state.agrupar === 'mesa') {
    // Um bloco por mesa, igual ao 12x36 abaixo (tituloBloco + cabeçalho + grupos próprios).
    for (const { mesa, grupos } of mesasComGrupos(principais)) {
      tituloBloco((mesa ? (mesa.nome ? `${mesa.codigo} — ${mesa.nome}` : mesa.codigo) : 'Sem mesa').toUpperCase());
      cabecalho('ESCALA');
      blocoEscala(grupos, grupos.flatMap((g) => g.grupo));
    }
  } else {
    cabecalho('ESCALA');
    const gruposPrincipais = gruposDaGrade(principais);
    blocoEscala(gruposPrincipais, gruposPrincipais.flatMap((g) => g.grupo));
  }
  if (revezamento.length) {
    tituloBloco('12X36');
    cabecalho('ESCALA');
    const grupos12 = grupos12x36(revezamento);
    blocoEscala(grupos12, grupos12.flatMap((g) => g.grupo));
  }

  // Sobreaviso: bloco próprio abaixo da escala, com título e cabeçalho (como na tela).
  const secoes = secoesSobreaviso();
  if (secoes.length) {
    tituloBloco('SOBREAVISO');
    cabecalho('HORAS');
  }
  const ausente = (id, d) => ['FERIAS', 'FERIAS_PJ', 'ATESTADO'].includes(cel.get(`${id}|${d}`)?.tipo);
  for (const { torre: t, porPessoa, cobertos, habilitados, descobertos, totalTorre, totalDe } of secoes) {
    const titulo =
      `Sobreaviso ${t.codigo} (${habilitados.length}${totalTorre ? ` · ${fmtHoras(totalTorre)}` : ''})` +
      (descobertos ? ` — ${descobertos} dia(s) sem ninguém` : '');
    linhaGrupo(titulo, dias.map((d) => ({ v: '', e: cobertos.has(d) ? XL.grupo : XL.semSobreaviso })));
    const corSA = { ...XL.trabalho, bold: true, size: 9 }; // mesma cor do Trabalho
    for (const c of habilitados) {
      linhas.push({
        celulas: [
          ...infoColaborador(c, { v: fmtHoras(totalDe(c.id)), e: XL.total }, horarioSobreaviso(t)),
          ...dias.map((d) => {
            const s = porPessoa.get(`${c.id}|${d}`);
            if (s?.tipo === 'FOLGA') return { v: '', e: XL.folga };
            if (s?.tipo === 'FERIAS' || s?.tipo === 'FERIAS_PJ') return { v: 'FÉRIAS', e: XL.ferias };
            if (s) return { v: s.horas != null ? fmtHoras(s.horas) : 'SOBREAVISO', e: corSA };
            return ausente(c.id, d) ? { v: '', e: XL.ausente } : vazioDoDia(d);
          }),
        ],
      });
    }
  }

  const blob = criarXlsx({
    aba: `Escala ${state.mes}`,
    colunas: [
      ...so([{ largura: 38 }, ...COLUNAS_INFO.map((c) => ({ largura: c.xl }))]),
      ...dias.map(() => ({ largura: 8 })),
    ],
    linhas,
    mesclar,
    congelar: { linhas: 1, colunas: INFO },
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `escala-${state.mes}.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('Excel gerado.');
}

// ----- Exportar Excel: Escala Extraordinária (todas as escalas do mês aberto, uma abaixo da outra, mesma
// visualização da aba Extraordinária: grupos de turno, sobreaviso, cores e filtro atual) -----
function exportarExcelExtra() {
  const lista = state.escalasExtraDoMes || [];
  if (!lista.length) {
    toast('Nenhuma escala extraordinária neste mês.', true);
    return;
  }
  const INFO = 5; // Nome, Torre, Turno, Mesa, Contrato
  const escalaReal = new Map((state.escala?.celulas || []).map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const linhas = [];
  const mesclar = [];
  let maxDias = 0;

  const tituloBloco = (texto) => {
    if (linhas.length) linhas.push({ altura: 12, celulas: [] });
    linhas.push({ altura: 22, celulas: [{ v: texto, e: { bold: true, size: 13, align: 'left' } }] });
  };
  const infoColaborador = (c) => {
    const torre = porId(state.torres, c?.torre_id);
    const turno = porId(state.turnos, c?.turno_id);
    const contrato = porId(state.contratos, c?.contrato_id);
    return [
      { v: (c?.nome || '—').toUpperCase(), e: { bold: true, align: 'left' } },
      { v: torre?.codigo || '' },
      { v: turno?.codigo || '' },
      { v: nomesMesas(c || {}).join(', ') },
      { v: contrato?.codigo || '' },
    ];
  };

  for (const e of lista) {
    const dias = diasExtra(e);
    maxDias = Math.max(maxDias, dias.length);
    const largura = INFO + dias.length;
    const cel = new Map(e.celulas.map((c) => [`${c.colaborador_id}|${c.data}`, c]));
    const linhaGrupo = (titulo) => {
      mesclar.push({ linha: linhas.length, de: 0, ate: largura - 1 });
      linhas.push({ altura: 20, celulas: [{ v: titulo.toUpperCase(), e: { ...XL.grupo, align: 'left' } }, ...Array.from({ length: largura - 1 }, () => ({ v: '', e: XL.grupo }))] });
    };
    const celulaDia = (id, d) => {
      if (escalaReal.get(`${id}|${d}`)?.tipo === 'FOLGA_BANCO') return { v: 'Banco', e: XL.folgaBanco };
      const x = cel.get(`${id}|${d}`);
      if (!x) return { v: '', e: XL.folga };
      if (x.tipo === 'TURNO') return { v: porId(state.turnos, x.turno_id)?.codigo || '', e: XL.trabalho };
      if (x.tipo === 'FERIAS') return { v: 'Férias', e: XL.ferias };
      if (x.tipo === 'SOBREAVISO') return { v: 'Sobreaviso', e: XL.sobreavisoExtra };
      if (x.tipo === 'FERIADO') return { v: 'Feriado', e: XL.feriadoExtra };
      return { v: '', e: XL.folga };
    };

    tituloBloco(`${e.nome || 'Escala extraordinária'} (${periodoExtraFmt(e)})`);
    linhas.push({
      altura: 30,
      celulas: [
        ...['NOME', 'TORRE', 'TURNO', 'MESA', 'CONTRATO'].map((v, i) => ({ v, e: { ...XL.cabecalho, align: i ? 'center' : 'left' } })),
        ...dias.map((d) => ({ v: `${SEMANA_ABREV[diaSemana(d)]}\n${d.slice(8)}/${d.slice(5, 7)}`, e: XL.cabecalho })),
      ],
    });
    for (const g of e.turnos) {
      const turno = porId(state.turnos, g.turno_id);
      const membros = g.colaborador_ids.filter((id) => passaFiltroExtra(porId(state.colaboradores, id)));
      linhaGrupo(`${turno?.codigo || turno?.nome || 'Turno'} (${membros.length})`);
      for (const id of membros) {
        linhas.push({ celulas: [...infoColaborador(porId(state.colaboradores, id)), ...dias.map((d) => celulaDia(id, d))] });
      }
    }
    const saIds = (e.sobreaviso?.colaborador_ids || []).filter((id) => passaFiltroExtra(porId(state.colaboradores, id)));
    if (saIds.length) {
      const saCel = new Map((e.sobreaviso?.celulas || []).map((c) => [`${c.colaborador_id}|${c.data}`, c]));
      linhaGrupo(`Sobreaviso (${saIds.length})`);
      for (const id of saIds) {
        linhas.push({
          celulas: [
            ...infoColaborador(porId(state.colaboradores, id)),
            ...dias.map((d) => {
              const s = saCel.get(`${id}|${d}`);
              return s ? { v: fmtHoras(s.horas), e: { ...XL.trabalho, bold: true } } : { v: '', e: XL.folga };
            }),
          ],
        });
      }
    }
  }

  const blob = criarXlsx({
    aba: `Extraordinária ${state.mes}`,
    colunas: [{ largura: 38 }, { largura: 8 }, { largura: 8 }, { largura: 14 }, { largura: 10 }, ...Array.from({ length: maxDias }, () => ({ largura: 8 }))],
    linhas,
    mesclar,
    congelar: { linhas: 1, colunas: INFO },
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `escala-extraordinaria-${state.mes}.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('Excel gerado.');
}

// ----- Exportar Excel: folgas e compensações agendadas pelo Banco de Horas no mês (uma coluna por dia de folga) -----

async function exportarFolgasPlanejadas() {
  let lancamentos;
  try {
    lancamentos = await api('GET', '/banco-horas');
  } catch (err) {
    toast(err.message, true);
    return;
  }
  const porColab = new Map();
  for (const l of lancamentos) {
    if (l.data.slice(0, 7) !== state.mes || (l.tipo !== 'FOLGA' && l.tipo !== 'FOLGA_PARCIAL')) continue;
    const dia = `${l.data.slice(8, 10)}/${l.data.slice(5, 7)}`;
    const texto = l.tipo === 'FOLGA_PARCIAL' ? `${dia} - ${fmtHoras(Math.abs(l.horas))}` : dia;
    if (!porColab.has(l.colaborador_id)) porColab.set(l.colaborador_id, []);
    porColab.get(l.colaborador_id).push({ data: l.data, texto });
  }
  if (!porColab.size) return toast('Nenhuma folga planejada neste mês.', true);

  const linhasColab = [...porColab.entries()]
    .map(([id, itens]) => ({ nome: porId(state.colaboradores, id)?.nome || '', itens: itens.sort((a, b) => (a.data < b.data ? -1 : 1)) }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  const maxDias = Math.max(...linhasColab.map((l) => l.itens.length));
  const hoje = hojeStr();

  const blob = criarXlsx({
    aba: `Folgas ${state.mes}`,
    colunas: [{ largura: 32 }, ...Array.from({ length: maxDias }, () => ({ largura: 14 }))],
    linhas: [
      {
        altura: 22,
        celulas: [
          { v: 'NOME', e: { ...XL.cabecalho, align: 'left' } },
          ...Array.from({ length: maxDias }, (_, i) => ({ v: `DIA ${i + 1}`, e: XL.cabecalho })),
        ],
      },
      ...linhasColab.map(({ nome, itens }) => ({
        celulas: [
          { v: nome, e: { bold: true, align: 'left' } },
          ...itens.map((it) => ({ v: it.texto, e: it.data <= hoje ? XL.trabalho : {} })),
          ...Array.from({ length: maxDias - itens.length }, () => ({ v: '' })),
        ],
      })),
    ],
    congelar: { linhas: 1, colunas: 1 },
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `folgas-planejadas-${state.mes}.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast('Excel gerado.');
}

// ----- grade da escala: horário por extenso, trabalho em verde e folga em vermelho -----

const SEMANA_ABREV = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB'];

function nomePlanilha(c, { escala, horario, arrastavel } = {}) {
  const torre = porId(state.torres, c.torre_id);
  const turno = porId(state.turnos, c.turno_id);
  const contrato = porId(state.contratos, c.contrato_id);
  return `<div class="pl">
    <span class="n" title="${esc(c.nome)}">${
      arrastavel ? '<span class="arrastar" draggable="true" title="Arraste para mudar a ordem dentro do grupo">⠿</span>' : ''
    }${esc(c.nome)}</span>
    <span data-k="torre">${esc(torre?.codigo || '')}</span>
    <span data-k="turno">${esc(turno?.codigo || '')}</span>
    <span data-k="mesa">${esc(nomesMesas(c).join(', '))}</span>
    <span data-k="contrato">${esc(contrato?.codigo || '')}</span>
    <span data-k="horario">${esc(horario ?? horarioDoTurno(turno))}</span>
    <span data-k="horario_fds" title="Turno de fim de semana">${esc(textoFds(c))}</span>
    <span data-k="escala">${escala ?? esc((turno?.padrao || '').toUpperCase())}</span>
    <span data-k="equipe">${esc(c.equipe || 'FIXO')}</span>
  </div>`;
}

// Dia sem lançamento na escala é exibido como folga (o banco não guarda nada para ele).
function classePlanilha(cel) {
  if (!cel) return 'p-folga';
  // FOLGA_BANCO: folga financiada pelo banco de horas (roxa) — só criada pelo painel de Banco de Horas.
  // FERIAS_PJ: férias agendadas pelo painel de Férias PJ — mesma cor visual da Férias manual.
  return {
    TURNO: 'p-trab', FOLGA: 'p-folga', FOLGA_BANCO: 'p-folga-banco', FERIAS: 'p-ferias', FERIAS_PJ: 'p-ferias', ATESTADO: 'p-atestado',
  }[cel.tipo];
}

const horarioDoTurno = (t) => (t ? `${t.inicio} às ${t.fim}` : '');
const ehFimDeSemana = (data) => [0, 6].includes(new Date(`${data}T12:00:00`).getDay());
// Dia coberto por alguma Escala Extraordinária do mês (marca o cabeçalho na Escala normal).
const estaEmPeriodoExtra = (d) => (state.periodosExtra || []).some((p) => d >= p.data_inicio && d <= p.data_fim);

// Dia de um colaborador específico que será substituído por uma Escala Extraordinária: ele está escalado
// (turno ou sobreaviso) numa escala extraordinária cujo período cobre esse dia.
const diaSubstituidoPorExtra = (colaboradorId, d) =>
  (state.escalasExtraDoMes || []).some(
    (ee) =>
      d >= ee.data_inicio &&
      d <= ee.data_fim &&
      (ee.turnos.some((g) => g.colaborador_ids.includes(colaboradorId)) || (ee.sobreaviso?.colaborador_ids || []).includes(colaboradorId))
  );
// Turno de fim de semana: um turno, nenhum (usa o normal) ou "Não participa" (fds_participa = 0, enviado como 'NP').
const naoParticipaFds = (c) => c?.fds_participa === 0;
const valorFds = (c) => (naoParticipaFds(c) ? 'NP' : c?.turno_fds_id ?? null);
const textoFds = (c) => (naoParticipaFds(c) ? 'Não participa' : horarioDoTurno(porId(state.turnos, c.turno_fds_id)));
// Turno esperado do colaborador no dia: sábado/domingo usam o turno de fim de semana, se houver
// (null = não trabalha no fim de semana).
function turnoDoDia(c, data) {
  // 12x36 trabalha pelo revezamento, inclusive no fim de semana: usa sempre o próprio turno.
  if (!ehFimDeSemana(data) || porId(state.turnos, c?.turno_id)?.padrao === '12x36') return c?.turno_id ?? null;
  if (naoParticipaFds(c)) return null;
  return c?.turno_fds_id || c?.turno_id || null;
}

// Opções do select de turno de fim de semana: vazio, "Não participa" e os turnos.
function opcoesFds(atual, rotulo, vazio) {
  return (
    `<option value="" ${atual === null || atual === '' ? 'selected' : ''}>${esc(vazio)}</option>` +
    `<option value="NP" ${atual === 'NP' ? 'selected' : ''}>Não participa</option>` +
    opcoes(state.turnos, typeof atual === 'number' ? atual : null, rotulo)
  );
}
// Horário do sobreaviso da torre (Cadastros → Sobreaviso); '—' se não definido.
const horarioSobreaviso = (t) => (t?.sobreaviso_inicio ? `${t.sobreaviso_inicio} às ${t.sobreaviso_fim}` : '—');

// Texto do quadrado do dia: vazio no turno esperado da pessoa naquele dia (normal ou de fim de semana — o horário
// fica nas colunas); o código do turno quando é outro; férias e atestado por extenso.
function textoPlanilha(cel, c) {
  if (!cel || cel.tipo === 'FOLGA' || cel.tipo === 'FOLGA_BANCO') return '';
  if (cel.tipo === 'TURNO') {
    return cel.turno_id !== turnoDoDia(c, cel.data) ? porId(state.turnos, cel.turno_id)?.codigo || '' : '';
  }
  return AUSENCIAS[cel.tipo].nome.toUpperCase();
}

// Compensações parciais do banco de horas (entra mais tarde / sai mais cedo), por "colaborador|data".
function compensacoesPorCelula(escala) {
  const m = new Map();
  for (const x of escala.compensacoes || []) {
    const k = `${x.colaborador_id}|${x.data}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(x);
  }
  return m;
}
const textoCompensacao = (x) =>
  `Compensação (banco de horas): ${fmtHoras(x.horas)} ${x.momento === 'ENTRADA' ? 'na entrada (entra mais tarde)' : 'na saída (sai mais cedo)'}`;
// Meio quadrado roxo: entrada pinta a metade de cima, saída a de baixo (no máximo uma compensação parcial por dia).
const classeCompensacao = (lista) => (lista[0] ? (lista[0].momento === 'ENTRADA' ? 'comp-entrada' : 'comp-saida') : '');

function tituloCelula(cel) {
  if (!cel) return 'Folga';
  if (cel.tipo === 'TURNO') {
    const t = porId(state.turnos, cel.turno_id);
    return t ? `${t.codigo} · ${horarioDoTurno(t)}` : '';
  }
  if (cel.tipo === 'FOLGA_BANCO') return 'Folga (banco de horas)';
  if (cel.tipo === 'FERIAS_PJ') return 'Férias (PJ)';
  return AUSENCIAS[cel.tipo].nome;
}

function iniciais(nome) {
  const p = nome.trim().split(/\s+/);
  return ((p[0]?.[0] || '') + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}

// Por torre: grupos na ordem das torres, colaboradores por turno.
// Por turno: um grupo por turno, exceto os 12x36, que ficam juntos num grupo por torre (12x36 N1, 12x36 N2…).
// Grupos na ordem do padrão (5x2, 6x1, 12x36…) e do horário; colaboradores pela torre (N1, N2…) e nome.
// Nos grupos 12x36, os colaboradores vêm primeiro pelo turno (TPA, TPB…).
// Ordem manual (arrastar e soltar) vem primeiro; quem não tem ordem manual vai depois, na ordem automática.
const comOrdemManual = (automatica) => (a, b) => {
  const oa = a.ordem_escala ?? null;
  const ob = b.ordem_escala ?? null;
  if (oa !== null && ob !== null && oa !== ob) return oa - ob;
  if (oa !== null && ob === null) return -1;
  if (oa === null && ob !== null) return 1;
  return automatica(a, b);
};

const eh12x36 = (c) => porId(state.turnos, c.turno_id)?.padrao === '12x36';

// Tabela 12x36: um grupo por torre (12x36 N1, 12x36 N2…), na ordem das torres; dentro, por turno (TPA, TPB…) e nome.
function grupos12x36(colabs) {
  const porCodigo = (a, b) => a.codigo.localeCompare(b.codigo, 'pt-BR', { numeric: true });
  const codigoTurno = (c) => porId(state.turnos, c.turno_id)?.codigo || '';
  return state.torres
    .map((torre) => {
      const membros = colabs
        .filter((c) => c.torre_id === torre.id)
        .sort(comOrdemManual((a, b) => codigoTurno(a).localeCompare(codigoTurno(b), 'pt-BR', { numeric: true }) || a.nome.localeCompare(b.nome)));
      const turnosDoGrupo = state.turnos.filter((t) => membros.some((c) => c.turno_id === t.id)).sort(porCodigo);
      return {
        titulo: `12X36 ${torre.codigo} — ${turnosDoGrupo.map((t) => t.codigo).join(' · ')}`,
        cabecalho: `<strong>12x36</strong> ${tagTorre(torre)} ${turnosDoGrupo.map(tagTurno).join(' ')}`,
        grupo: membros,
      };
    })
    .filter((g) => g.grupo.length);
}

function gruposDaGrade(colabs) {
  // Fim de semana: um bloco por torre (na ordem do cadastro), cada um ordenado por Horário FDS (A a Z) e
  // depois nome; dentro, uma faixa lateral colore cada sequência de mesmo turno de fim de semana.
  // Quem não participa dos fins de semana, ou não tem turno de FDS definido, fica de fora desta visão.
  if (state.agrupar === 'fds') {
    const porHorarioFds = (a, b) => textoFds(a).localeCompare(textoFds(b), 'pt-BR', { numeric: true }) || a.nome.localeCompare(b.nome);
    return state.torres
      .map((t) => ({
        titulo: `Fim de semana: ${t.codigo} — ${t.nome}`,
        cabecalho: `${tagTorre(t)} ${esc(t.nome)}`,
        grupo: colabs.filter((c) => !naoParticipaFds(c) && c.turno_fds_id && c.torre_id === t.id).sort(comOrdemManual(porHorarioFds)),
        ladoPorMembro: (c) => {
          const tf = porId(state.turnos, c.turno_fds_id);
          if (!tf) return null;
          return { chave: tf.id, cor: tf.cor, chip: tagTurno(tf), titulo: `${tf.codigo} — ${tf.nome} · ${tf.inicio} às ${tf.fim}` };
        },
      }))
      .filter((g) => g.grupo.length);
  }
  // Por turno: dentro de cada turno, colaboradores pela ordem das torres e depois nome.
  const ordemTorre = new Map(state.torres.map((t, i) => [t.id, i]));
  const porTorre = (a, b) =>
    (ordemTorre.get(a.torre_id) ?? 999) - (ordemTorre.get(b.torre_id) ?? 999) || a.nome.localeCompare(b.nome);
  const turnos = [...state.turnos].sort(
    (a, b) => ORDEM_PADRAO.indexOf(a.padrao) - ORDEM_PADRAO.indexOf(b.padrao) || a.inicio.localeCompare(b.inicio)
  );

  // Os 12x36 ficam na tabela própria (grupos12x36).
  const grupos = turnos
    .filter((t) => t.padrao !== '12x36')
    .map((t) => ({
      titulo: `${t.codigo} — ${t.nome} (${t.inicio} às ${t.fim})`,
      cabecalho: `${tagTurno(t)} ${esc(t.nome)} <span class="muted">${t.inicio} às ${t.fim}</span>`,
      grupo: colabs.filter((c) => c.turno_id === t.id).sort(comOrdemManual(porTorre)),
    }));
  // Quem está sem turno (ou com um turno que não existe mais) não pode sumir da escala.
  grupos.push({
    titulo: 'Sem turno',
    cabecalho: '<span class="muted">Sem turno</span>',
    grupo: colabs.filter((c) => !porId(state.turnos, c.turno_id)).sort(comOrdemManual(porTorre)),
  });
  return grupos.filter((g) => g.grupo.length);
}

// Agrupar por Mesa: um quadro (tabela própria) por mesa — ordem e cor do cadastro de Mesas — e, dentro
// dele, subgrupos por turno (mesmo critério do ramo "turno" de gruposDaGrade). Mesa é multivalor: quem tem
// 2 mesas aparece nos 2 quadros. Quem não tem mesa nenhuma cai no quadro "Sem mesa", pra não sumir da escala.
function mesasComGrupos(colabs) {
  const ordemTorre = new Map(state.torres.map((t, i) => [t.id, i]));
  const porTorre = (a, b) =>
    (ordemTorre.get(a.torre_id) ?? 999) - (ordemTorre.get(b.torre_id) ?? 999) || a.nome.localeCompare(b.nome);
  const turnos = [...state.turnos]
    .filter((t) => t.padrao !== '12x36')
    .sort((a, b) => ORDEM_PADRAO.indexOf(a.padrao) - ORDEM_PADRAO.indexOf(b.padrao) || a.inicio.localeCompare(b.inicio));
  const gruposDe = (membros) =>
    [
      ...turnos.map((t) => ({
        titulo: `${t.codigo} — ${t.nome} (${t.inicio} às ${t.fim})`,
        cabecalho: `${tagTurno(t)} ${esc(t.nome)} <span class="muted">${t.inicio} às ${t.fim}</span>`,
        grupo: membros.filter((c) => c.turno_id === t.id).sort(comOrdemManual(porTorre)),
      })),
      {
        titulo: 'Sem turno',
        cabecalho: '<span class="muted">Sem turno</span>',
        grupo: membros.filter((c) => !porId(state.turnos, c.turno_id)).sort(comOrdemManual(porTorre)),
      },
    ].filter((g) => g.grupo.length);
  const mesasOrdenadas = [...state.mesas].sort((a, b) => a.ordem - b.ordem || a.codigo.localeCompare(b.codigo));
  // Filtro de coluna independente por quadro (state.filtrosMesa[chave]) — não existe pra quem não tem mesa
  // ainda quando clicam no botão a primeira vez, por isso o `|| {}`.
  const comFiltro = (membros, chave) => membros.filter((c) => passaFiltros(c, COLUNAS_ESCALA, state.filtrosMesa[chave] || {}));
  return [
    ...mesasOrdenadas.map((m) => ({ mesa: m, grupos: gruposDe(comFiltro(colabs.filter((c) => c.mesa_ids?.includes(m.id)), String(m.id))) })),
    { mesa: null, grupos: gruposDe(comFiltro(colabs.filter((c) => !c.mesa_ids?.length), 'sem')) },
  ].filter((q) => q.grupos.length);
}

// Esconde as colunas desmarcadas na engrenagem e ajusta a largura do bloco de informações.
function aplicarColunas(wrap) {
  const visiveis = COLUNAS_INFO.filter((c) => !state.colunasOcultas.has(c.k));
  for (const c of COLUNAS_INFO) wrap.classList.toggle(`oc-${c.k}`, state.colunasOcultas.has(c.k));
  wrap.style.setProperty('--pl-cols', ['minmax(0, 1fr)', ...visiveis.map((c) => `${c.px}px`)].join(' '));
  wrap.style.setProperty('--pl-larg', `${254 + visiveis.reduce((n, c) => n + c.px + 8, 0)}px`);
}

// Engrenagem da escala: marcar/desmarcar as colunas exibidas (vale também para o Excel).
function abrirColunas(ancora) {
  const desenhar = () =>
    `<div class="hd">Colunas exibidas</div>
     <label class="col-opcao"><input type="checkbox" checked disabled> Nome</label>
     ${COLUNAS_INFO.map(
       (c) =>
         `<label class="col-opcao"><input type="checkbox" data-coluna="${c.k}" ${state.colunasOcultas.has(c.k) ? '' : 'checked'}> ${esc(c.nome)}</label>`
     ).join('')}
     <hr><button data-todas>Mostrar todas</button>`;
  const aplicar = () => {
    salvarPreferencia('colunasOcultas', [...state.colunasOcultas].join(','));
    aplicarColunas($('#grid'));
  };
  abrirPopover(ancora, desenhar(), null);
  popover.onchange = (e) => {
    const k = e.target.dataset?.coluna;
    if (!k) return;
    if (e.target.checked) state.colunasOcultas.delete(k);
    else state.colunasOcultas.add(k);
    aplicar();
  };
  popover.querySelector('[data-todas]').onclick = () => {
    state.colunasOcultas.clear();
    aplicar();
    popover.querySelectorAll('[data-coluna]').forEach((i) => (i.checked = true));
  };
}

// Mês a partir do qual o colaborador entra no sobreaviso: o próprio, ou o Mês início da escala; '' = sem restrição.
const inicioSobreaviso = (c) => c.sobreaviso_mes_inicio || c.mes_inicio || '';
// Último mês no sobreaviso: o menor entre o Fim sobreaviso e o Mês fim; '' = sem fim.
const fimSobreaviso = (c) => [c.sobreaviso_mes_fim, c.mes_fim].filter(Boolean).sort()[0] || '';

// Dados de cada seção de sobreaviso do mês (usados pela grade e pelo Excel).
// Cada colaborador habilitado tem uma linha; várias pessoas podem cobrir a mesma torre no mesmo dia.
function secoesSobreaviso() {
  const { dias, sobreaviso } = state.escala;
  return state.torres
    .filter((t) => t.permite_sobreaviso && t.ativo && t.sobreaviso_visivel)
    .map((t) => {
      const lanc = sobreaviso.filter((s) => s.torre_id === t.id);
      // Dias marcados como folga/férias no sobreaviso não contam como cobertos.
      const cobertos = new Set(lanc.filter((s) => !s.tipo).map((s) => s.data));
      return {
        torre: t,
        porPessoa: new Map(lanc.map((s) => [`${s.colaborador_id}|${s.data}`, s])),
        cobertos,
        habilitados: state.colaboradores
          .filter(
            (c) =>
              c.na_escala &&
              passaFiltroEscala(c) &&
              // Habilitado só a partir do Início sobreaviso; quem já tem lançamento no mês sempre aparece.
              ((ativoNoMes(c, state.mes) &&
                c.sobreaviso_torre_id === t.id &&
                inicioSobreaviso(c) <= state.mes &&
                (!fimSobreaviso(c) || state.mes <= fimSobreaviso(c))) ||
                lanc.some((s) => s.colaborador_id === c.id))
          )
          .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
        descobertos: dias.filter((d) => !cobertos.has(d)).length,
        totalTorre: lanc.reduce((n, s) => n + (s.horas || 0), 0),
        totalDe: (id) => lanc.filter((s) => s.colaborador_id === id).reduce((n, s) => n + (s.horas || 0), 0),
      };
    });
}

const periodoExtraFmt = (e) => {
  const f = (d) => d.split('-').reverse().join('/');
  return `${f(e.data_inicio)} a ${f(e.data_fim)}`;
};

// Todos os dias (YYYY-MM-DD) do período da escala extraordinária, inclusive.
function diasExtra(e) {
  const dias = [];
  for (let d = e.data_inicio; d <= e.data_fim; d = somarDias(d, 1)) dias.push(d);
  return dias;
}

// Uma escala extraordinária, como cartão com grade dia-a-dia. Admin edita direto aqui (sem diálogo):
// botão "+ Adicionar colaborador" e clique em qualquer célula escolhem turno/pessoa na hora (ou pelo pincel).
// "editavel" e "podeExcluir" chegam iguais (podeEditarEscala()): mesma trava "Editar"/"Salvar" do topo da
// tela (única pra tela toda); com a escala travada, a Extraordinária é só consulta.
// Busca por nome + filtros por coluna (Torre/Turno/Mesa/Contrato, estilo Excel) — mesmo padrão de
// passaFiltroEscala, só que com o filtro próprio da Extraordinária (state.filtrosEscalaExtra).
function passaFiltroExtra(c) {
  return passaFiltros(c || {}, COLUNAS_ESCALA, state.filtrosEscalaExtra);
}

function cartaoEscalaExtra(e, editavel, podeExcluir, escalaReal) {
  const dias = diasExtra(e);
  const cel = new Map(e.celulas.map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const colTorre = (c) => `<td class="torre-col">${esc(codigoDe(state.torres, c?.torre_id))}</td>`;
  const colTurno = (c) => `<td class="torre-col">${esc(codigoDe(state.turnos, c?.turno_id))}</td>`;
  const colMesa = (c) => `<td class="torre-col">${esc(nomesMesas(c || {}).join(', '))}</td>`;
  const colContrato = (c) => `<td class="torre-col">${esc(codigoDe(state.contratos, c?.contrato_id))}</td>`;
  const celulasDe = (id) =>
    dias
      .map((d) => {
        const banco = escalaReal?.get(`${id}|${d}`)?.tipo === 'FOLGA_BANCO';
        const x = cel.get(`${id}|${d}`);
        const turno = x?.tipo === 'TURNO' ? porId(state.turnos, x.turno_id) : null;
        const ferias = x?.tipo === 'FERIAS';
        const sobreaviso = x?.tipo === 'SOBREAVISO';
        const feriado = x?.tipo === 'FERIADO';
        const we = [0, 6].includes(diaSemana(d)) ? 'we' : '';
        // Banco de horas tem prioridade visual (a pessoa já tem folga agendada); senão turno/férias/sobreaviso/feriado/folga, igual à Escala normal.
        const corCel = banco ? 'ee-banco' : turno ? 'ee-trab' : ferias ? 'ee-ferias' : sobreaviso ? 'ee-sobreaviso' : feriado ? 'ee-feriado' : 'ee-folga';
        const conteudo = banco ? 'Banco' : ferias ? 'Férias' : sobreaviso ? 'Sobreaviso' : feriado ? 'Feriado' : '';
        return editavel
          ? `<td class="${we} ${corCel} ee-cel" data-ee-cel="${e.id}:${id}:${d}">${conteudo}</td>`
          : `<td class="${we} ${corCel}">${conteudo}</td>`;
      })
      .join('');
  const grupos = e.turnos.length
    ? e.turnos
        .map((g) => {
          const turno = porId(state.turnos, g.turno_id);
          const membros = g.colaborador_ids.filter((id) => passaFiltroExtra(porId(state.colaboradores, id)));
          const acoesGrupo = editavel
            ? ` <button type="button" class="ghost" data-ee-add-colab="${e.id}:${g.id}">+ Adicionar colaborador</button>
                ${podeExcluir ? `<button type="button" class="ghost danger icon" data-ee-del-turno="${e.id}:${g.id}" title="Remover turno">✕</button>` : ''}`
            : '';
          const cabecalho = `<tr class="group"><td class="name">${tagTurno(turno)} <span class="muted">(${membros.length})</span>${acoesGrupo}</td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td colspan="${dias.length}"></td></tr>`;
          const linhas = membros.length
            ? membros
                .map((id) => {
                  const c = porId(state.colaboradores, id);
                  const alca = editavel ? '<span class="arrastar" draggable="true" title="Arraste para reordenar dentro do turno">⠿</span> ' : '';
                  const remover = podeExcluir
                    ? ` <button type="button" class="chip-remover" data-ee-del-colab="${e.id}:${g.id}:${id}" title="Remover">✕</button>`
                    : '';
                  return `<tr data-colab="${id}" data-ee-grupo="${e.id}:${g.id}"><td class="name">${alca}${esc(c?.nome || '—')}${remover}</td>${colTorre(c)}${colTurno(c)}${colMesa(c)}${colContrato(c)}${celulasDe(id)}</tr>`;
                })
                .join('')
            : `<tr><td class="name muted">Ninguém ainda</td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td colspan="${dias.length}"></td></tr>`;
          return cabecalho + linhas;
        })
        .join('')
    : `<tr><td class="name muted">Nenhum turno adicionado ainda.</td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td colspan="${dias.length}"></td></tr>`;

  // Sobreaviso: seção própria, independente dos turnos — mesmo conceito da Escala normal (linha por
  // colaborador, horas lançadas por dia), sem regra de torre/mês (tudo manual, igual ao resto da Extraordinária).
  const saIds = (e.sobreaviso?.colaborador_ids || []).filter((id) => passaFiltroExtra(porId(state.colaboradores, id)));
  const saCel = new Map((e.sobreaviso?.celulas || []).map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const saCelulasDe = (id) =>
    dias
      .map((d) => {
        const x = saCel.get(`${id}|${d}`);
        const we = [0, 6].includes(diaSemana(d)) ? 'we' : '';
        const corCel = x ? 'ee-trab' : 'ee-folga';
        return editavel
          ? `<td class="${we} ${corCel} ee-sa-cel" data-ee-sa-cel="${e.id}:${id}:${d}">${x ? fmtHoras(x.horas) : ''}</td>`
          : `<td class="${we} ${corCel}">${x ? fmtHoras(x.horas) : ''}</td>`;
      })
      .join('');
  const acoesSa = editavel ? ` <button type="button" class="ghost" data-ee-add-sa="${e.id}">+ Adicionar</button>` : '';
  const sobreaviso =
    editavel || saIds.length
      ? `<tr class="group sa-group"><td class="name">Sobreaviso <span class="muted">(${saIds.length})</span>${acoesSa}</td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td colspan="${dias.length}"></td></tr>` +
        (saIds.length
          ? saIds
              .map((id) => {
                const c = porId(state.colaboradores, id);
                const remover = podeExcluir
                  ? ` <button type="button" class="chip-remover" data-ee-del-sa="${e.id}:${id}" title="Remover">✕</button>`
                  : '';
                return `<tr><td class="name">${esc(c?.nome || '—')}${remover}</td>${colTorre(c)}${colTurno(c)}${colMesa(c)}${colContrato(c)}${saCelulasDe(id)}</tr>`;
              })
              .join('')
          : editavel
            ? `<tr><td class="name muted">Ninguém de sobreaviso ainda</td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td class="torre-col"></td><td colspan="${dias.length}"></td></tr>`
            : '')
      : '';

  const cabDias = dias
    .map((d) => `<th class="${[0, 6].includes(diaSemana(d)) ? 'we' : ''}">${SEMANA_ABREV[diaSemana(d)]}<small>${d.slice(8)}/${d.slice(5, 7)}</small></th>`)
    .join('');
  return `<div class="card extra-card">
    <div class="extra-card-head">
      <strong>${esc(e.nome || 'Escala extraordinária')}</strong><span class="muted">${esc(periodoExtraFmt(e))}</span>
      ${editavel ? `<button class="ghost" data-ee-add-turno="${e.id}">+ Adicionar turno</button>` : ''}
    </div>
    <div class="extra-grade-wrap" data-ee-wrap="${e.id}"><table class="grid extra-grade"><thead><tr>${['nome', 'torre', 'turno', 'mesa', 'contrato']
      .map((chave) => `<th class="th-filtro${chave === 'nome' ? ' name' : ''}">${COLUNAS_ESCALA[chave].rotulo} ${botaoFiltro(chave, state.filtrosEscalaExtra)}</th>`)
      .join('')}${cabDias}</tr></thead><tbody>${grupos}${sobreaviso}</tbody></table></div>
  </div>`;
}

// Pincel da Escala Extraordinária: mesmos 4 pincéis da Escala normal (Trabalho/Folga/Férias/Limpar), mais
// um pincel amarelo "Sobreaviso" só daqui (pinta/arrasta nas linhas de sobreaviso da própria Extraordinária).
// Trabalho sempre usa o turno do próprio grupo da linha — não dá mais pra pintar um turno diferente.
let eePintando = false;
document.addEventListener('mouseup', () => (eePintando = false));

// Barra "Pincel" da Escala Extraordinária — só aparece com a Escala em modo edição (mesma trava "Editar"/
// "Salvar" do topo da tela, única pra tela toda). Mesmas classes/cores (quadrado q-trabalho/q-folga/
// q-ferias/q-limpar/q-sobreaviso) da legenda da Escala normal (renderLegenda).
function legendaExtra() {
  const quadrado = (v, cls, nome) =>
    `<button type="button" data-ee-pincel="${esc(v)}" class="pincel-cor ${
      state.eePincel === v ? 'active' : ''
    }" title="${esc(nome)}" aria-label="${esc(nome)}"><span class="quadrado ${cls}"></span></button>`;
  const chips =
    quadrado('TRABALHO', 'q-trabalho', 'Trabalho') +
    quadrado('FOLGA', 'q-folga', 'Folga') +
    quadrado('FERIAS', 'q-ferias', 'Férias') +
    quadrado('', 'q-limpar', 'Limpar') +
    quadrado('SOBREAVISO', 'q-sobreaviso', 'Sobreaviso') +
    quadrado('FERIADO', 'q-feriado', 'Feriado');
  return `<div class="legend ee-legend">
    <span class="label">Pincel:</span>${chips}
    ${state.eePincel !== null ? '<span class="label" style="margin-left:8px">Pincel ativo — Esc para sair</span>' : ''}
  </div>`;
}

// Aplica o pincel ativo numa célula da Escala Extraordinária — clique direto ou arraste do pincel,
// igual à Escala normal: atualiza a tela na hora e manda pro servidor em segundo plano.
// Trabalho resolve o turno do próprio grupo (turnoGrupoId); Férias e Sobreaviso gravam tipo FERIAS/
// SOBREAVISO (sem turno); Folga/Limpar apagam a célula (vazio/folga — aqui não existe padrão semanal
// pra "limpar" voltar). Sobreaviso vale em qualquer linha (turno ou sobreaviso dedicado).
async function aplicarCelulaExtra(eeId, colaboradorId, data, pincel, turnoGrupoId) {
  const ee = (state.escalasExtraDoMes || []).find((x) => x.id === eeId);
  if (!ee) return;
  let turnoId = null;
  let tipo = 'TURNO';
  if (pincel === 'TRABALHO') {
    turnoId = ee.turnos.find((g) => g.id === turnoGrupoId)?.turno_id ?? null;
    if (!turnoId) return;
  } else if (pincel === 'FERIAS') {
    tipo = 'FERIAS';
  } else if (pincel === 'SOBREAVISO') {
    tipo = 'SOBREAVISO';
  } else if (pincel === 'FERIADO') {
    tipo = 'FERIADO';
  }
  const i = ee.celulas.findIndex((c) => c.colaborador_id === colaboradorId && c.data === data);
  const atual = i >= 0 ? ee.celulas[i] : null;
  const igual =
    tipo === 'FERIAS' || tipo === 'SOBREAVISO' || tipo === 'FERIADO'
      ? atual?.tipo === tipo
      : turnoId
        ? atual?.turno_id === turnoId && atual?.tipo === 'TURNO'
        : !atual;
  if (igual) return;
  if (i >= 0) ee.celulas.splice(i, 1);
  if (turnoId || tipo === 'FERIAS' || tipo === 'SOBREAVISO' || tipo === 'FERIADO')
    ee.celulas.push({ colaborador_id: colaboradorId, data, turno_id: turnoId, tipo });
  renderGradeExtra($('#grid'));
  try {
    await api('PUT', `/escalas-extraordinarias/${eeId}/celula`, { colaborador_id: colaboradorId, data, turno_id: turnoId, tipo });
  } catch (err) {
    toast(err.message, true);
    await carregarEscalaExtraDoMes();
    renderGradeExtra($('#grid'));
  }
}

function pintarExtra(td) {
  const [eeId, colabId, data] = td.dataset.eeCel.split(':');
  const grupo = td.closest('tr[data-ee-grupo]')?.dataset.eeGrupo.split(':')[1];
  aplicarCelulaExtra(Number(eeId), Number(colabId), data, state.eePincel, Number(grupo));
}

// Pincel amarelo "Sobreaviso": arrasta ligando o sobreaviso (horasPontuais()) nas células sob o mouse,
// igual aos outros pincéis da Extraordinária. O clique direto (sem pincel) continua alternando on/off.
function pintarSaExtra(td) {
  const [eeId, colabId, data] = td.dataset.eeSaCel.split(':');
  aplicarCelulaSobreavisoExtra(Number(eeId), Number(colabId), data, horasPontuais());
}

// Lança/remove horas de sobreaviso num dia — clique liga (horasPontuais(), já usado pelo sobreaviso
// normal) ou desliga, sem popup. Mesma atualização otimista das células de turno.
async function aplicarCelulaSobreavisoExtra(eeId, colaboradorId, data, horas) {
  const ee = (state.escalasExtraDoMes || []).find((x) => x.id === eeId);
  if (!ee) return;
  const celulas = ee.sobreaviso.celulas;
  const i = celulas.findIndex((c) => c.colaborador_id === colaboradorId && c.data === data);
  const atual = i >= 0 ? celulas[i] : null;
  if ((atual?.horas ?? null) === (horas ?? null)) return;
  if (i >= 0) celulas.splice(i, 1);
  if (horas) celulas.push({ colaborador_id: colaboradorId, data, horas });
  renderGradeExtra($('#grid'));
  try {
    await api('PUT', `/escalas-extraordinarias/${eeId}/sobreaviso-celula`, { colaborador_id: colaboradorId, data, horas });
  } catch (err) {
    toast(err.message, true);
    await carregarEscalaExtraDoMes();
    renderGradeExtra($('#grid'));
  }
}

// Nova ordem (arrastar e soltar) dos membros de um grupo de turno — atualização otimista + PUT, igual
// ao padrão das outras ações da Escala Extraordinária.
async function reordenarColaboradorExtra(eeId, turnoGrupoId, ids) {
  const ee = (state.escalasExtraDoMes || []).find((x) => x.id === Number(eeId));
  const grupo = ee?.turnos.find((g) => g.id === Number(turnoGrupoId));
  if (!grupo) return;
  grupo.colaborador_ids = ids;
  renderGradeExtra($('#grid'));
  try {
    await api('PUT', `/escalas-extraordinarias/${eeId}/turnos/${turnoGrupoId}/ordem`, { ids });
  } catch (err) {
    toast(err.message, true);
    await carregarEscalaExtraDoMes();
    renderGradeExtra($('#grid'));
  }
}

// Grade dia-a-dia (mesmo padrão visual da Escala normal: dias em coluna, colaboradores em linha) das
// escalas extraordinárias do mês. Admin edita direto na tela (com a escala em modo edição); quem não é
// admin, ou com a escala travada, só vê.
function renderGradeExtra(wrap) {
  const lista = state.escalasExtraDoMes || [];
  const admin = !!state.usuario?.admin;
  const podeExcluir = podeEditarEscala();
  // Folgas de banco da Escala normal (mesmo mês) refletidas (só visual) na grade da Extraordinária.
  const escalaReal = new Map((state.escala?.celulas || []).map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const cartoes = !lista.length
    ? `<div class="empty">Nenhuma escala extraordinária neste mês.${
        podeExcluir
          ? ' <button class="ghost" data-ee-criar>+ Criar escala extraordinária</button>'
          : admin
            ? ' Clique em Editar, no topo da tela, pra criar uma.'
            : ' Peça a um admin pra criar uma.'
      }</div>`
    : lista.map((e) => cartaoEscalaExtra(e, podeExcluir, podeExcluir, escalaReal)).join('');
  // innerHTML troca os nós do zero a cada clique (pincel) — sem isso, o scroll horizontal de cada cartão
  // voltaria pro início a cada pintada, dando a impressão de que a grade "anda sozinha".
  const scrolls = new Map(
    [...wrap.querySelectorAll('[data-ee-wrap]')].map((el) => [el.dataset.eeWrap, el.scrollLeft])
  );
  wrap.innerHTML = (podeExcluir ? legendaExtra() : '') + cartoes;
  wrap.querySelectorAll('[data-ee-wrap]').forEach((el) => {
    if (scrolls.has(el.dataset.eeWrap)) el.scrollLeft = scrolls.get(el.dataset.eeWrap);
  });
  if (!admin) return;
  const recarregar = () => carregarEscalaExtraDoMes().then(() => renderGradeExtra(wrap));
  // #grid é o mesmo elemento reaproveitado entre as abas (Turno/Fim de semana/Extraordinária) — sem essa
  // trava, o onclick ficava "grudado" no wrap depois de visitar a Extraordinária uma vez e continuava
  // disparando (ex.: nos filtros ▾ da escala normal), trocando a grade visível pela da Extraordinária
  // mesmo com outra aba ativa.
  wrap.onclick = (e) => {
    if (state.agrupar !== 'extra') return;
    const pincelBtn = e.target.closest('[data-ee-pincel]');
    if (pincelBtn) {
      const v = pincelBtn.dataset.eePincel;
      state.eePincel = state.eePincel === v ? null : v;
      return renderGradeExtra(wrap);
    }
    const filtroBtn = e.target.closest('[data-filtro]');
    if (filtroBtn) {
      const chave = filtroBtn.dataset.filtro;
      const col = COLUNAS_ESCALA[chave];
      const assignados = state.escalasExtraDoMes.flatMap((x) => [
        ...x.turnos.flatMap((g) => g.colaborador_ids),
        ...(x.sobreaviso?.colaborador_ids || []),
      ]);
      const base = assignados.map((id) => col.valor(porId(state.colaboradores, id) || {}));
      return abrirFiltro(filtroBtn, {
        titulo: col.rotulo,
        valores: base,
        selecionados: state.filtrosEscalaExtra[chave],
        aoAplicar(sel) {
          if (sel) state.filtrosEscalaExtra[chave] = sel;
          else delete state.filtrosEscalaExtra[chave];
          renderGradeExtra(wrap);
        },
      });
    }
    if (e.target.closest('[data-ee-criar]')) return dialogNovaEscalaExtra();
    const addTurnoBtn = e.target.closest('[data-ee-add-turno]');
    if (addTurnoBtn) {
      const eeId = Number(addTurnoBtn.dataset.eeAddTurno);
      const ee = state.escalasExtraDoMes.find((x) => x.id === eeId);
      const disponiveis = state.turnos.filter((t) => t.ativo && !ee.turnos.some((g) => g.turno_id === t.id));
      return abrirSeletorUnico(addTurnoBtn, {
        itens: disponiveis,
        rotulo: (t) => `${t.codigo} — ${t.nome}`,
        vazio: 'Todos os turnos já foram adicionados',
        async aoEscolher(t) {
          try {
            await api('POST', `/escalas-extraordinarias/${eeId}/turnos`, { turno_id: t.id });
            await recarregar();
          } catch (err) {
            toast(err.message, true);
          }
        },
      });
    }
    const delTurnoBtn = e.target.closest('[data-ee-del-turno]');
    if (delTurnoBtn) {
      const [eeId, turnoGrupoId] = delTurnoBtn.dataset.eeDelTurno.split(':');
      if (!confirm('Remover este turno e todo mundo dentro dele desta escala extraordinária?')) return;
      api('DELETE', `/escalas-extraordinarias/${eeId}/turnos/${turnoGrupoId}`)
        .then(recarregar)
        .catch((err) => toast(err.message, true));
      return;
    }
    const addBtn = e.target.closest('[data-ee-add-colab]');
    if (addBtn) {
      const [eeId, turnoGrupoId] = addBtn.dataset.eeAddColab.split(':');
      // Exclusão por TODAS as escalas extraordinárias do mês: uma pessoa não fica em duas ao mesmo tempo.
      const usados = new Set(state.escalasExtraDoMes.flatMap((x) => x.turnos.flatMap((g) => g.colaborador_ids)));
      const disponiveis = state.colaboradores
        .filter((c) => !usados.has(c.id))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      return abrirSeletorUnico(addBtn, {
        itens: disponiveis,
        rotulo: (c) => c.nome,
        detalhe: (c) => [porId(state.torres, c.torre_id)?.codigo, porId(state.turnos, c.turno_id)?.codigo].filter(Boolean).join(' · '),
        busca: true,
        vazio: 'Nenhum colaborador disponível (todos já estão em alguma escala extraordinária deste mês)',
        async aoEscolher(c) {
          try {
            await api('POST', `/escalas-extraordinarias/${eeId}/turnos/${turnoGrupoId}/colaboradores`, { colaborador_id: c.id });
            await recarregar();
          } catch (err) {
            toast(err.message, true);
          }
        },
      });
    }
    const delBtn = e.target.closest('[data-ee-del-colab]');
    if (delBtn) {
      const [eeId, turnoGrupoId, colabId] = delBtn.dataset.eeDelColab.split(':');
      if (!confirm('Remover este colaborador? As células dele nesta escala extraordinária somem junto.')) return;
      api('DELETE', `/escalas-extraordinarias/${eeId}/turnos/${turnoGrupoId}/colaboradores/${colabId}`)
        .then(recarregar)
        .catch((err) => toast(err.message, true));
      return;
    }
    const td = e.target.closest('[data-ee-cel]');
    if (td) {
      if (state.eePincel !== null) return; // já aplicado no mousedown
      const [eeId, colabId, data] = td.dataset.eeCel.split(':');
      const itens = [{ id: null, codigo: '', nome: 'Vazio / folga' }, ...state.turnos.filter((t) => t.ativo)];
      abrirSeletorUnico(td, {
        itens,
        rotulo: (t) => (t.id === null ? t.nome : `${t.codigo} — ${t.nome}`),
        async aoEscolher(t) {
          try {
            await api('PUT', `/escalas-extraordinarias/${eeId}/celula`, { colaborador_id: Number(colabId), data, turno_id: t.id });
            await recarregar();
          } catch (err) {
            toast(err.message, true);
          }
        },
      });
      return;
    }
    const addSaBtn = e.target.closest('[data-ee-add-sa]');
    if (addSaBtn) {
      const eeId = Number(addSaBtn.dataset.eeAddSa);
      const ee = state.escalasExtraDoMes.find((x) => x.id === eeId);
      const usados = new Set(ee.sobreaviso?.colaborador_ids || []);
      const disponiveis = state.colaboradores.filter((c) => !usados.has(c.id)).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      return abrirSeletorUnico(addSaBtn, {
        itens: disponiveis,
        rotulo: (c) => c.nome,
        detalhe: (c) => [porId(state.torres, c.torre_id)?.codigo, porId(state.turnos, c.turno_id)?.codigo].filter(Boolean).join(' · '),
        busca: true,
        vazio: 'Nenhum colaborador disponível',
        async aoEscolher(c) {
          try {
            await api('POST', `/escalas-extraordinarias/${eeId}/sobreaviso`, { colaborador_id: c.id });
            await recarregar();
          } catch (err) {
            toast(err.message, true);
          }
        },
      });
    }
    const delSaBtn = e.target.closest('[data-ee-del-sa]');
    if (delSaBtn) {
      const [eeId, colabId] = delSaBtn.dataset.eeDelSa.split(':');
      if (!confirm('Remover este colaborador do sobreaviso? As horas lançadas dele somem junto.')) return;
      api('DELETE', `/escalas-extraordinarias/${eeId}/sobreaviso/${colabId}`)
        .then(recarregar)
        .catch((err) => toast(err.message, true));
      return;
    }
    const saTd = e.target.closest('[data-ee-sa-cel]');
    if (saTd) {
      if (state.eePincel !== null) return; // pincel amarelo já aplicado no mousedown
      const [eeId, colabId, data] = saTd.dataset.eeSaCel.split(':');
      aplicarCelulaSobreavisoExtra(Number(eeId), Number(colabId), data, saTd.textContent.trim() ? null : horasPontuais());
    }
  };
  // Arrastar pinta a célula sob o mouse com o pincel armado — ligado uma vez só (wrap persiste entre renders).
  if (!wrap.dataset.eeArrastoLigado) {
    wrap.dataset.eeArrastoLigado = '1';
    wrap.addEventListener('mousedown', (e) => {
      if (!podeEditarEscala() || state.eePincel === null || e.button !== 0) return;
      const td = e.target.closest('[data-ee-cel]');
      if (td) {
        e.preventDefault();
        eePintando = true;
        pintarExtra(td);
        return;
      }
      // Pincel amarelo (Sobreaviso) também pinta direto na linha dedicada de sobreaviso (horas), que usa
      // outro modelo (horasPontuais, não tipo de célula) — mesmo pincel, mecânica própria.
      if (state.eePincel === 'SOBREAVISO') {
        const saTd = e.target.closest('[data-ee-sa-cel]');
        if (saTd) {
          e.preventDefault();
          eePintando = true;
          pintarSaExtra(saTd);
        }
      }
    });
    wrap.addEventListener('mouseover', (e) => {
      if (!eePintando) return;
      const td = e.target.closest('[data-ee-cel]');
      if (td) return pintarExtra(td);
      if (state.eePincel === 'SOBREAVISO') {
        const saTd = e.target.closest('[data-ee-sa-cel]');
        if (saTd) pintarSaExtra(saTd);
      }
    });
    // Arrastar pela alça ⠿ reordena dentro do mesmo grupo de turno — mesma mecânica de
    // ligarEventosGrade (Escala normal), só que grava a ordem num grupo da Extraordinária.
    let arrastoExtra = null;
    const limparMarcasExtra = () => {
      wrap.classList.remove('em-arrasto');
      wrap.querySelectorAll('.drop-acima, .drop-abaixo, .arrastando, .mesmo-grupo').forEach((tr) => tr.classList.remove('drop-acima', 'drop-abaixo', 'arrastando', 'mesmo-grupo'));
    };
    wrap.addEventListener('dragstart', (e) => {
      const alca = e.target.closest?.('.arrastar');
      const tr = alca?.closest('tr[data-ee-grupo]');
      if (!tr) return;
      arrastoExtra = { id: Number(tr.dataset.colab), grupo: tr.dataset.eeGrupo };
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(arrastoExtra.id));
      const cartao = document.createElement('div');
      cartao.className = 'cartao-arrasto';
      cartao.textContent = `⠿ ${porId(state.colaboradores, arrastoExtra.id)?.nome || ''}`;
      document.body.append(cartao);
      e.dataTransfer.setDragImage?.(cartao, 16, 16);
      setTimeout(() => cartao.remove(), 0);
      requestAnimationFrame(() => {
        tr.classList.add('arrastando');
        wrap.classList.add('em-arrasto');
        wrap.querySelectorAll(`tr[data-ee-grupo="${arrastoExtra.grupo}"]`).forEach((x) => x.classList.add('mesmo-grupo'));
      });
    });
    const linhaAlvoExtra = (e) => {
      const tr = e.target.closest?.('tr[data-ee-grupo]');
      return arrastoExtra && tr && tr.dataset.eeGrupo === arrastoExtra.grupo && Number(tr.dataset.colab) !== arrastoExtra.id ? tr : null;
    };
    wrap.addEventListener('dragover', (e) => {
      const tr = linhaAlvoExtra(e);
      if (!tr) return;
      e.preventDefault();
      const r = tr.getBoundingClientRect();
      const acima = e.clientY < r.top + r.height / 2;
      wrap.querySelectorAll('.drop-acima, .drop-abaixo').forEach((x) => x !== tr && x.classList.remove('drop-acima', 'drop-abaixo'));
      tr.classList.toggle('drop-acima', acima);
      tr.classList.toggle('drop-abaixo', !acima);
    });
    wrap.addEventListener('drop', (e) => {
      const tr = linhaAlvoExtra(e);
      if (!tr) return;
      e.preventDefault();
      const acima = tr.classList.contains('drop-acima');
      const [eeId, turnoGrupoId] = arrastoExtra.grupo.split(':');
      const ids = [...wrap.querySelectorAll(`tr[data-ee-grupo="${arrastoExtra.grupo}"]`)]
        .map((x) => Number(x.dataset.colab))
        .filter((id) => id !== arrastoExtra.id);
      const pos = ids.indexOf(Number(tr.dataset.colab)) + (acima ? 0 : 1);
      ids.splice(pos, 0, arrastoExtra.id);
      arrastoExtra = null;
      limparMarcasExtra();
      reordenarColaboradorExtra(eeId, turnoGrupoId, ids);
    });
    wrap.addEventListener('dragend', () => {
      arrastoExtra = null;
      limparMarcasExtra();
    });
  }
}

function renderGrade() {
  const wrap = $('#grid');
  if (!wrap) return;
  // Extraordinária: não é grade dia-a-dia nem mexe na escala real, é só "turno → pessoas" do período. Tela à parte.
  if (state.agrupar === 'extra') return renderGradeExtra(wrap);
  if (!state.escala) return;
  const { dias, celulas } = state.escala;
  const hoje = hojeStr();
  const cel = new Map(celulas.map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const comp = compensacoesPorCelula(state.escala);
  const colabs = colaboradoresVisiveis();

  const clsDia = (d) => {
    const w = diaSemana(d);
    return [w === 0 || w === 6 ? 'we' : '', d === hoje ? 'hoje' : ''].join(' ');
  };

  // Agrupamento "Mesa": cada quadro tem seu próprio filtro por coluna (mesaKey identifica o quadro pro
  // clique do filtro saber em qual bucket de state.filtrosMesa mexer); nos demais agrupamentos, mesaKey vem
  // undefined e os botões usam o filtro global de sempre (state.filtrosEscala).
  const cabNomeDe = (filtros, mesaKey) => {
    const bf = (chave) => botaoFiltro(chave, filtros, mesaKey);
    return `<div class="pl"><span>Nome ${bf('nome')}</span>`
      + `<span data-k="torre">Torre ${bf('torre')}</span><span data-k="turno">Turno ${bf('turno')}</span><span data-k="mesa">Mesa ${bf('mesa')}</span>`
      + `<span data-k="contrato">Contrato ${bf('contrato')}</span><span data-k="horario">Horário ${bf('horario')}</span>`
      + `<span data-k="horario_fds">Horário FDS ${bf('horario_fds')}</span><span data-k="escala">Escala ${bf('escala')}</span>`
      + `<span data-k="equipe">Equipe ${bf('equipe')}</span></div>`;
  };
  const cabNome = cabNomeDe(state.filtrosEscala);
  const cabDias = dias
    .map(
      (d) =>
        `<th class="${clsDia(d)} ${estaEmPeriodoExtra(d) ? 'ee-periodo' : ''}" title="${
          estaEmPeriodoExtra(d) ? 'Dia coberto por uma Escala Extraordinária' : ''
        }">${SEMANA_ABREV[diaSemana(d)]}<small>${d.slice(8)}/${d.slice(5, 7)}</small></th>`
    )
    .join('');
  // Uma tabela de escala (cabeçalho, grupos e a linha "Em serviço" dos seus colaboradores).
  const tabelaEscala = (chave, grupos, membros, vazio, cabNomeDaTabela = cabNome, lateral = true) => {
    const arrastavel = podeEditarEscala();
    // Além da faixa lateral "por grupo inteiro" (lateral=true), um grupo pode trazer ladoPorMembro: colore
    // cada sequência de membros com a mesma chave (ex.: turno de fim de semana) dentro de um cabeçalho normal.
    const temLado = lateral || grupos.some((g) => g.ladoPorMembro);
    let t = temLado
      ? `<table class="grid planilha teste-grupo-lateral"><thead><tr><th class="group-side"></th><th class="name">${cabNomeDaTabela}</th>${cabDias}</tr></thead><tbody>`
      : `<table class="grid planilha"><thead><tr><th class="name">${cabNomeDaTabela}</th>${cabDias}</tr></thead><tbody>`;
    if (vazio) {
      t += temLado
        ? `<tr><td class="group-side"></td><td class="name muted">${vazio}</td><td colspan="${dias.length}"></td></tr>`
        : `<tr><td class="name muted">${vazio}</td><td colspan="${dias.length}"></td></tr>`;
    }
    for (const [gi, { cabecalho, grupo, ladoPorMembro }] of grupos.entries()) {
      if (!lateral && cabecalho)
        t += `<tr class="group">${temLado ? '<td class="group-side"></td>' : ''}<td class="name">${cabecalho} <span class="muted">(${grupo.length})</span></td><td colspan="${dias.length}"></td></tr>`;
      // Lateral: só uma faixa na cor do turno, sem texto visível; nome/horário aparece no title ao passar o mouse.
      const chip = cabecalho.match(/^<span class="tag[^>]*>.*?<\/span>/)?.[0] || cabecalho;
      const cor = chip.match(/--c:([^;"]+)/)?.[1] || '';
      const tituloLado = cabecalho.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      for (const [mi, c] of grupo.entries()) {
        let ladoGrupo = '';
        if (lateral && mi === 0) {
          ladoGrupo = `<td class="group-side" rowspan="${grupo.length}" style="--c:${esc(cor)}" data-tip="${tituloLado}"><div>${chip}</div></td>`;
        } else if (!lateral && ladoPorMembro) {
          const info = ladoPorMembro(c);
          const infoAnterior = mi > 0 ? ladoPorMembro(grupo[mi - 1]) : null;
          if (!infoAnterior || !info || infoAnterior.chave !== info.chave) {
            let tamanho = 1;
            while (grupo[mi + tamanho] && ladoPorMembro(grupo[mi + tamanho])?.chave === info?.chave) tamanho++;
            ladoGrupo = info
              ? `<td class="group-side" rowspan="${tamanho}" style="--c:${esc(info.cor)}" data-tip="${esc(info.titulo)}"><div>${info.chip}</div></td>`
              : `<td class="group-side" rowspan="${tamanho}"></td>`;
          }
        }
        const subgrupo = ladoPorMembro ? ladoPorMembro(c)?.chave ?? '' : '';
        t += `<tr data-colab="${c.id}" data-grupo="${chave}-${gi}" ${
          subgrupo !== '' ? `data-subgrupo="${esc(String(subgrupo))}"` : ''
        }>${ladoGrupo}<td class="name">${nomePlanilha(c, { arrastavel })}</td>`;
        for (const d of dias) {
          const x = cel.get(`${c.id}|${d}`);
          const cp = comp.get(`${c.id}|${d}`) || [];
          const substituido = diaSubstituidoPorExtra(c.id, d);
          const titulo = [tituloCelula(x), ...cp.map(textoCompensacao), substituido ? 'Dia substituído por uma Escala Extraordinária' : '']
            .filter(Boolean)
            .join('\n');
          t += `<td class="cell ${clsDia(d)} ${classePlanilha(x)} ${classeCompensacao(cp)} ${substituido ? 'ee-substitui' : ''}" data-c="${
            c.id
          }" data-d="${d}" title="${esc(titulo)}">${textoPlanilha(x, c)}</td>`;
        }
        t += '</tr>';
      }
    }
    // Quantos estão em turno por dia (entre os colaboradores desta tabela). Dedup por id: no
    // agrupamento Mesa, quem tem 2 mesas aparece 2x em `membros` e não pode contar em dobro.
    const membrosUnicos = [...new Map(membros.map((c) => [c.id, c])).values()];
    t += `</tbody><tfoot><tr class="sep">${temLado ? '<td class="group-side"></td>' : ''}<td class="name">Em serviço</td>${dias
      .map((d) => {
        const n = membrosUnicos.filter((c) => cel.get(`${c.id}|${d}`)?.tipo === 'TURNO').length;
        const poucos = ehFimDeSemana(d) && n < MINIMO_FDS;
        return `<td class="${clsDia(d)}" ${poucos ? `title="Menos de ${MINIMO_FDS} em serviço no fim de semana"` : ''}>${
          poucos ? `${n}<span class="alerta-fds">!!!</span>` : n || '<span class="muted">0</span>'
        }</td>`;
      })
      .join('')}</tr></tfoot></table>`;
    return t;
  };

  // Escala principal e, abaixo, o 12x36 em tabela própria.
  const principais = colabs.filter((c) => !eh12x36(c));
  const revezamento = colabs.filter(eh12x36);
  // "Em serviço" conta só quem aparece em cada tabela (ex.: a visão Fim de semana oculta quem não participa).
  const exibidos = (grupos) => grupos.flatMap((g) => g.grupo);
  let html = '';
  if (state.agrupar === 'mesa') {
    // Um quadro (tabela própria) por mesa, com a cor do cadastro de Mesas pintando a faixa toda do título
    // (sem tag), mesmo esquema das outras tabelas extras (12x36, Sobreaviso) desta tela.
    const todosQuadros = mesasComGrupos(principais);
    const quadros = state.mesaSelecionada
      ? todosQuadros.filter((q) => (state.mesaSelecionada === 'sem' ? !q.mesa : String(q.mesa?.id) === state.mesaSelecionada))
      : todosQuadros;
    for (const { mesa, grupos } of quadros) {
      const mesaKey = mesa ? String(mesa.id) : 'sem';
      const titulo = mesa ? esc(mesa.nome ? `${mesa.codigo} — ${mesa.nome}` : mesa.codigo) : '<span class="muted">Sem mesa</span>';
      const cabQuadro = cabNomeDe(state.filtrosMesa[mesaKey] || {}, mesaKey);
      html += `<div class="tabela-titulo" style="--c:${esc(mesa?.cor || '')}">${titulo}</div>${tabelaEscala(`m${mesaKey}`, grupos, exibidos(grupos), '', cabQuadro)}`;
    }
    if (!quadros.length) html += tabelaEscala('p', [], [], 'Nenhum colaborador.');
  } else {
    const gruposPrincipais = gruposDaGrade(principais);
    html = tabelaEscala('p', gruposPrincipais, exibidos(gruposPrincipais), colabs.length ? '' : 'Nenhum colaborador.', cabNome, state.agrupar !== 'fds');
  }
  if (revezamento.length) {
    html += `<div class="tabela-titulo">12x36</div>${tabelaEscala('12', grupos12x36(revezamento), exibidos(grupos12x36(revezamento)))}`;
  }

  // Sobreaviso: tabela própria abaixo da escala, com o mesmo cabeçalho de dias (as colunas ficam alinhadas).
  // Cada colaborador habilitado tem uma linha, com as horas de cada dia e o total do mês.
  const secoes = secoesSobreaviso();
  if (secoes.length) {
    const bfSA = (chave) => botaoFiltro(chave, state.filtrosEscala);
    const cabSA = `<div class="pl"><span>Nome ${bfSA('nome')}</span>`
      + `<span data-k="torre">Torre ${bfSA('torre')}</span><span data-k="turno">Turno ${bfSA('turno')}</span><span data-k="mesa">Mesa ${bfSA('mesa')}</span>`
      + `<span data-k="contrato">Contrato ${bfSA('contrato')}</span><span data-k="horario">Horário</span><span data-k="horario_fds">Horário FDS</span>`
      + `<span data-k="escala">Horas</span><span data-k="equipe">Equipe ${bfSA('equipe')}</span></div>`;
    html += `<div class="tabela-titulo">Sobreaviso</div>
      <table class="grid sa-tabela planilha"><thead><tr><th class="name">${cabSA}</th>${cabDias}</tr></thead><tbody>`;
  }
  const ausencia = (id, d) => ['FERIAS', 'FERIAS_PJ', 'ATESTADO'].includes(cel.get(`${id}|${d}`)?.tipo);
  for (const { torre: t, porPessoa, cobertos, habilitados, descobertos, totalTorre, totalDe } of secoes) {
    html += `<tr class="group sa-group"><td class="name">Sobreaviso ${tagSobreaviso(t)} <span class="muted">(${habilitados.length}${
      totalTorre ? ` · ${fmtHoras(totalTorre)}` : ''
    })</span>${descobertos ? ` <span class="sa-alerta">${descobertos} dia(s) sem ninguém</span>` : ''}</td>${dias
      .map((d) => `<td class="${cobertos.has(d) ? '' : 'sa-vazio'} ${d === hoje ? 'hoje' : ''}" title="${cobertos.has(d) ? '' : 'Sem sobreaviso'}"></td>`)
      .join('')}</tr>`;
    if (!habilitados.length) {
      html += `<tr><td class="name muted">Nenhum colaborador com sobreaviso ${esc(t.codigo)}.</td><td colspan="${dias.length}"></td></tr>`;
    }
    for (const c of habilitados) {
      const total = totalDe(c.id);
      const totalTxt = `<strong class="sa-total" title="Total de horas de sobreaviso no mês">${fmtHoras(total)}</strong>`;
      html += `<tr class="sa-row"><td class="name">${nomePlanilha(c, { escala: totalTxt, horario: horarioSobreaviso(t) })}</td>${dias
        .map((d) => {
          const s = porPessoa.get(`${c.id}|${d}`);
          const aus = ausencia(c.id, d);
          const marca = s?.tipo ? AUSENCIAS[s.tipo] : null;
          const conteudo = marca ? (s.tipo === 'FERIAS' ? 'FÉRIAS' : '') : s ? (s.horas != null ? fmtHoras(s.horas) : 'SOBREAVISO') : '';
          const titulo = marca
            ? `${marca.nome} no sobreaviso ${t.codigo}`
            : s
              ? `Sobreaviso ${t.codigo}${s.horas != null ? ` · ${fmtHoras(s.horas)}` : ''}`
              : aus
                ? 'Ausente (férias/atestado)'
                : '';
          const cls = marca ? `p-${marca.cls}` : s ? 'sa-on p-trab' : ''; // sobreaviso com a cor do Trabalho
          return `<td class="sa-cell ${clsDia(d)} ${cls} ${aus && !s ? 'sa-aus' : ''}" style="--c:${esc(
            t.cor
          )}" data-t="${t.id}" data-c="${c.id}" data-d="${d}" title="${esc(titulo)}">${conteudo}</td>`;
        })
        .join('')}</tr>`;
    }
  }
  if (secoes.length) html += '</tbody></table>';
  wrap.innerHTML = html;
  wrap.classList.toggle('recolhido', state.detalhesRecolhidos);
  aplicarColunas(wrap);
  const limpar = $('#limpar-filtros-escala');
  if (limpar) limpar.hidden = !Object.keys(state.filtrosEscala).length;
  const ordemPadrao = $('#ordem-padrao');
  if (ordemPadrao) ordemPadrao.hidden = !podeEditarEscala() || !state.colaboradores.some((c) => c.ordem_escala != null);
  wrap.classList.toggle('somente-leitura', !podeEditarEscala());
  renderKpisEscala(cel, hoje);
  aplicarDestaqueGrade();
}

// Destaque da faixa lateral (clique no "agrupador" colorido): guardado fora do DOM porque renderGrade()
// reconstrói o HTML inteiro a cada edição (pintar célula etc.) e apagaria o destaque se ele só vivesse em
// classes/dataset da tabela. Identifica a tabela pela posição (ordem em que aparecem em #grid).
let destaqueGrade = null; // { indice, grupo, subgrupo } ou null
function aplicarDestaqueGrade() {
  const wrap = $('#grid');
  if (!wrap) return;
  wrap.querySelectorAll('table').forEach((tabela, indice) => {
    tabela.classList.remove('tem-destaque');
    tabela.querySelectorAll('tr.em-destaque').forEach((x) => x.classList.remove('em-destaque'));
    delete tabela.dataset.destaque;
    if (!destaqueGrade || destaqueGrade.indice !== indice) return;
    const { grupo, subgrupo } = destaqueGrade;
    tabela.dataset.destaque = `${grupo}|${subgrupo}`;
    tabela.classList.add('tem-destaque');
    tabela.querySelectorAll(`tr[data-grupo="${grupo}"]`).forEach((x) => {
      if ((x.dataset.subgrupo || '') === subgrupo) x.classList.add('em-destaque');
    });
  });
}

// Indicadores rápidos da equipe (dados reais, hoje): não dependem dos filtros da tabela.
function renderKpisEscala(cel, hoje) {
  const el = $('#kpis-escala');
  if (!el) return;
  const equipe = state.colaboradores.filter((c) => naEscalaNoMes(c, hoje.slice(0, 7)));
  const situacao = (c) => cel.get(`${c.id}|${hoje}`)?.tipo || 'FOLGA';
  const emServico = equipe.filter((c) => situacao(c) === 'TURNO').length;
  const folga = equipe.length - emServico;
  const semCobertura = state.turnos.filter(
    (t) => t.ativo && t.padrao !== '12x36' && equipe.some((c) => c.turno_id === t.id) && !equipe.some((c) => c.turno_id === t.id && situacao(c) === 'TURNO')
  ).length;
  const kpi = (valor, rotulo, cor) => `<div class="kpi" style="--c:${cor}"><div class="v">${valor}</div><div class="r"><i></i>${esc(rotulo)}</div></div>`;
  el.innerHTML =
    kpi(equipe.length, 'Colaboradores', '#9ca3af') +
    kpi(emServico, 'Em serviço hoje', '#3fa35b') +
    kpi(folga, 'De folga hoje', '#d9534f') +
    kpi(semCobertura, 'Turnos sem ninguém hoje', '#d9a520') +
    kpi(podeEditarEscala() ? 'Editando' : 'Travada', 'Modo', '#2563eb');
}

// Só admins lançam na escala e no sobreaviso; os demais veem em modo leitura.
const podeEditarEscala = () => !!state.usuario?.admin && state.escalaEditando;

function renderLegenda() {
  const el = $('#legenda');
  if (!el) return;
  // Na aba Extraordinária a grade é outra (própria legenda, dentro de #grid) — esses pincéis (Trabalho,
  // Série variável/fixa, Padrão de trabalho) não se aplicam lá; sem isso, sobravam 2 barras de pincel juntas.
  if (!podeEditarEscala() || state.agrupar === 'extra') {
    state.pincel = null;
    el.innerHTML = '';
    return;
  }
  const item = (v, chip, rotulo, titulo = '') =>
    `<button data-pincel="${v}" class="${state.pincel === v ? 'active' : ''}" title="${esc(titulo)}">${chip}${esc(rotulo)}</button>`;
  // Pincéis da escala: só um quadrado colorido (o nome fica na dica e para leitores de tela).
  const quadrado = (v, cls, nome, titulo = nome) =>
    `<button data-pincel="${v}" class="pincel-cor ${state.pincel === v ? 'active' : ''}" title="${esc(titulo)}" aria-label="${esc(
      nome
    )}"><span class="quadrado ${cls}"></span></button>`;
  const serie = lerSerie(state.serieSA);
  const resumoSA = serie.length === 1 ? (serie[0] === null ? 'folga' : fmtHoras(serie[0])) : `${serie.length} dias`;
  const fixas =
    state.torres
      .filter((t) => t.permite_sobreaviso && t.padrao_sobreaviso)
      .map((t) => `${t.codigo}: ${descreverSerie(t.padrao_sobreaviso)}`)
      .join('\n') || 'Nenhuma torre com série fixa (Cadastros → Torres)';
  // "Trabalho" aplica o turno cadastrado de cada colaborador; atestado fica no clique da célula.
  // "Folga" e "Limpar" também valem nas linhas de sobreaviso (folga = sem sobreaviso no dia).
  // "Série variável" (☎) usa a série configurável (⚙): com 1 dia é pontual e pinta arrastando; com mais, prévia + clique.
  // "Série" aplica a série fixa da torre (N3/ESPEC, N2…) a partir do dia clicado, com prévia ao passar o mouse.
  el.innerHTML =
    `<span class="label">Pincel:</span>` +
    quadrado('TRABALHO', 'q-trabalho', 'Trabalho') +
    quadrado('FOLGA', 'q-folga', 'Folga', 'Folga — na escala ou no sobreaviso (no sobreaviso, substitui as horas do dia)') +
    quadrado('FERIAS', 'q-ferias', 'Férias') +
    quadrado('', 'q-limpar', 'Limpar', 'Limpar — na escala volta ao turno normal; no sobreaviso apaga as horas do dia') +
    (state.torres.some((t) => t.permite_sobreaviso && t.ativo && t.sobreaviso_visivel)
      ? `<span class="legend-sep"></span>` +
        // Série variável: o pincel e a configuração (⚙) num só botão dividido.
        `<span class="grupo-pincel">${item(
          'SA',
          '<span class="chip sa-chip">☎</span>',
          `Série variável · ${resumoSA}`,
          `Série variável: ${descreverSerie(state.serieSA)}`
        )}<button class="serie-cfg" id="cfg-serie-sa" title="Configurar a série variável" aria-label="Configurar a série variável">⚙</button></span>` +
        item('SERIE', '<span class="chip sa-chip">⇶</span>', 'Série fixa', fixas)
      : '') +
    `<span class="legend-sep"></span>` +
    // Padrão de trabalho: o pincel e a configuração (⚙) num só botão dividido, igual à Série variável.
    `<span class="grupo-pincel">${item(
      'PADRAO_TRAB',
      '<span class="chip sa-chip">↻</span>',
      'Padrão de trabalho',
      !state.padraoTrabFim
        ? 'Configure o padrão (⚙) e clique numa linha da escala pra aplicar'
        : state.padraoTrabModo === 'serie'
          ? `Série até ${state.padraoTrabFim.split('-').reverse().join('/')} — clique num dia pra começar`
          : `${state.padraoTrabIni.split('-').reverse().join('/')} a ${state.padraoTrabFim.split('-').reverse().join('/')} — clique numa linha pra aplicar`
    )}<button class="serie-cfg" id="cfg-padrao-trab" title="Configurar o padrão de trabalho" aria-label="Configurar o padrão de trabalho">⚙</button></span>` +
    (state.pincel !== null ? `<span class="label" style="margin-left:8px">Pincel ativo — Esc para sair</span>` : '');
  el.onclick = (e) => {
    if (e.target.closest('#cfg-padrao-trab')) return dialogPadraoTrabalho();
    if (e.target.closest('#cfg-serie-sa')) return dialogSerieSA();
    const b = e.target.closest('button[data-pincel]');
    if (!b) return;
    state.pincel = state.pincel === b.dataset.pincel ? null : b.dataset.pincel;
    limparPrevia();
    renderLegenda();
  };
}

function opcoesCelula() {
  return (
    state.turnos
      .filter((t) => t.ativo)
      .map(
        (t) =>
          `<button data-v="T:${t.id}"><span class="chip" style="--c:${esc(t.cor)}">${esc(t.codigo)}</span> ${t.inicio} – ${t.fim}</button>`
      )
      .join('') +
    '<hr>' +
    Object.entries(AUSENCIAS)
      .map(([k, a]) => `<button data-v="${k}"><span class="chip ${a.cls}">${a.sigla}</span> ${a.nome}</button>`)
      .join('') +
    '<hr><button data-v="">Limpar</button>'
  );
}

// "T:<id>" | FOLGA | FERIAS | ATESTADO | "" → corpo da API
// "Trabalho" usa o turno do cadastro — no sábado/domingo, o turno de fim de semana (se a pessoa tiver).
function decodificar(v, colaboradorId, data) {
  // "" (Limpar) também volta ao trabalho normal: célula vazia já renderiza como folga, então
  // apagar o lançamento de quem trabalha não devolvia o verde — agora Limpar = Trabalho aqui.
  if (!v || v === 'TRABALHO') {
    // Quem não participa dos fins de semana recebe folga no sábado e no domingo.
    const turno = turnoDoDia(porId(state.colaboradores, colaboradorId), data);
    return turno ? { tipo: 'TURNO', turno_id: turno } : { tipo: 'FOLGA', turno_id: null };
  }
  if (v.startsWith('T:')) return { tipo: 'TURNO', turno_id: Number(v.slice(2)) };
  return { tipo: v, turno_id: null };
}

let avisoFolgaBancoEm = 0;

async function aplicarCelula(colaboradorId, data, v) {
  const { tipo, turno_id } = decodificar(v, colaboradorId, data);
  const lista = state.escala.celulas;
  const i = lista.findIndex((c) => c.colaborador_id === colaboradorId && c.data === data);
  const anterior = i >= 0 ? lista[i] : null;
  // Folga de banco é fixa: só o painel de Banco de Horas cria/remove (o servidor também recusa).
  if (anterior && anterior.tipo === 'FOLGA_BANCO') {
    // Um aviso só por arraste do pincel (não um por célula roxa atravessada).
    if (Date.now() - avisoFolgaBancoEm > 3000) {
      avisoFolgaBancoEm = Date.now();
      toast('Folga de banco é fixa — para mudar esse dia, exclua o agendamento no Banco de Horas.', true);
    }
    return;
  }
  if (anterior && anterior.tipo === tipo && anterior.turno_id === turno_id) return;
  if (!anterior && !tipo) return;

  // Atualização otimista; em caso de erro recarrega do servidor.
  if (i >= 0) lista.splice(i, 1);
  if (tipo) lista.push({ colaborador_id: colaboradorId, data, tipo, turno_id });
  renderGrade();
  try {
    await api('PUT', '/escala/celula', { colaborador_id: colaboradorId, data, tipo, turno_id });
  } catch (e) {
    toast(e.message, true);
    carregarEscala();
  }
}

const fmtHoras = (h) => `${String(Number(h.toFixed(2))).replace('.', ',')}h`;

// Padrão "12,F,5" → [12, null, 5] (null = folga).
const lerSerie = (padrao) => (padrao ? padrao.split(',').map((t) => (t === 'F' ? null : Number(t))) : []);
const descreverSerie = (padrao) => lerSerie(padrao).map((h) => (h === null ? 'folga' : fmtHoras(h))).join(' · ');

function somarDias(data, n) {
  return new Date(Date.parse(`${data}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

// ----- editor da série: quantidade de dias e as horas de cada dia (vazio = folga) -----
// O valor final fica no campo oculto "padrao_sobreaviso" (ex.: "12,F,5,5").

function editorSerieHtml(padrao) {
  return `<div class="serie-editor" data-serie>
    <input type="hidden" name="padrao_sobreaviso" value="${esc(padrao || '')}">
    <label class="field"><span>Série de sobreaviso — quantidade de dias</span>
      <input type="number" data-serie-dias min="0" max="62" step="1" value="${lerSerie(padrao).length}"></label>
    <div class="serie-dias" data-serie-grade></div>
    <p class="hint" data-serie-resumo></p>
  </div>`;
}

function ligarEditorSerie(raiz) {
  const box = raiz.querySelector('[data-serie]');
  if (!box) return;
  const oculto = box.querySelector('input[name=padrao_sobreaviso]');
  const qtd = box.querySelector('[data-serie-dias]');
  const grade = box.querySelector('[data-serie-grade]');
  const resumo = box.querySelector('[data-serie-resumo]');
  let valores = lerSerie(oculto.value).map((h) => (h === null ? '' : String(h).replace('.', ',')));

  const sincronizar = () => {
    let valido = true;
    valores = [...grade.querySelectorAll('input')].map((inp) => {
      const v = inp.value.trim();
      const h = Number(v.replace(',', '.'));
      const ok = !v || (h > 0 && h <= 24);
      inp.classList.toggle('invalido', !ok);
      valido &&= ok;
      return v;
    });
    // Vazio = folga; valores inválidos seguem como estão para o servidor recusar com a mensagem.
    oculto.value = valores.map((v) => (v ? v.replace(',', '.') : 'F')).join(',');
    resumo.textContent = !valores.length
      ? 'Sem série: o pincel Série não funciona nesta torre.'
      : valido
        ? `Série: ${descreverSerie(oculto.value)}`
        : 'Use horas entre 0,5 e 24, ou deixe vazio para folga.';
  };
  const montar = () => {
    const n = Math.max(0, Math.min(62, Math.floor(Number(qtd.value)) || 0));
    valores = Array.from({ length: n }, (_, i) => valores[i] ?? '');
    grade.innerHTML = valores
      .map(
        (v, i) =>
          `<label class="serie-dia"><span>Dia ${i + 1}</span><input inputmode="decimal" value="${esc(v)}" placeholder="folga"></label>`
      )
      .join('');
    sincronizar();
  };
  qtd.oninput = montar;
  grade.oninput = sincronizar;
  montar();
}

// Configura a série do pincel Sobreaviso: quantidade de dias e horas de cada dia (fica salva no navegador).
function dialogSerieSA() {
  abrirDialog({
    titulo: 'Série do pincel Sobreaviso',
    confirmar: 'Usar esta série',
    corpo: `${editorSerieHtml(state.serieSA)}
      <p class="hint">Com 1 dia o pincel é pontual (clique ou arraste). Com mais dias, a série aparece esmaecida ao passar
        o mouse numa linha de sobreaviso e é aplicada no clique. As séries fixas (N3/ESPEC, N2) ficam no pincel "Série fixa".</p>`,
    aoAbrir: ligarEditorSerie,
    async onSubmit(form) {
      const tokens = valor(form, 'padrao_sobreaviso').split(',').filter(Boolean);
      if (!tokens.length) throw new Error('A série precisa ter ao menos 1 dia.');
      const normal = tokens.map((t) => {
        if (t === 'F') return 'F';
        const h = Number(t);
        if (!(h > 0 && h <= 24)) throw new Error('Use horas entre 0,5 e 24, ou deixe vazio para folga.');
        return String(Math.round(h * 2) / 2);
      });
      state.serieSA = normal.join(',');
      salvarPreferencia('serieSA', state.serieSA);
      state.pincel = 'SA';
      limparPrevia();
      renderLegenda();
    },
  });
}

// Configura o pincel "Padrão de trabalho": período e o padrão semanal (seg a dom). Clicar em "Usar este
// padrão" salva e arma o pincel; aplicar é clicar numa linha da escala (o padrão é alinhado às datas reais).
const DIAS_SEMANA_PT = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
function dialogPadraoTrabalho() {
  const diasMes = state.escala?.dias || [];
  const inicio = state.padraoTrabIni || diasMes[0] || `${state.mes}-01`;
  const fim = state.padraoTrabFim || diasMes[diasMes.length - 1] || diasMes[0] || `${state.mes}-01`;
  abrirDialog({
    titulo: 'Padrão de trabalho',
    confirmar: 'Usar este padrão',
    corpo: `
      <div class="row">
        <label class="field" data-campo-de><span>De *</span><input type="date" name="inicio" value="${inicio}"></label>
        <label class="field"><span data-rotulo-fim>Até *</span><input type="date" name="fim" required value="${fim}"></label>
      </div>
      <input type="hidden" name="ciclo" value="${state.padraoTrabCiclo}">
      <input type="hidden" name="modo" value="${state.padraoTrabModo}">
      <div class="rp-presets">
        <span class="muted">Padrão:</span>
        <button type="button" class="ghost" data-preset="TC">TC</button>
        <button type="button" class="ghost" data-preset="TP">TP</button>
      </div>
      <p class="hint" data-dica></p>
      <div class="rp-ciclo" data-grade></div>
      <label class="check"><input type="checkbox" name="ignorar_ferias" ${
        state.padraoTrabIgnorarFerias ? 'checked' : ''
      }> Ignorar dias de férias (segue o plano, mas não sobrescreve quem está de férias)</label>`,
    aoAbrir(form) {
      const oculto = form.elements.ciclo;
      const modoOculto = form.elements.modo;
      const grade = form.querySelector('[data-grade]');
      const campoDe = form.querySelector('[data-campo-de]');
      const rotuloFim = form.querySelector('[data-rotulo-fim]');
      const dica = form.querySelector('[data-dica]');
      const sync = () => {
        const serie = modoOculto.value === 'serie';
        campoDe.hidden = serie;
        form.elements.inicio.required = !serie;
        rotuloFim.textContent = serie ? 'Data limite *' : 'Até *';
        dica.textContent = serie
          ? 'Clique numa célula da escala: o ciclo começa ali e se repete todo dia até a data limite, sem olhar o dia da semana.'
          : 'Alinhado ao dia da semana, entre "De" e "Até".';
        const ciclo = oculto.value.split(',');
        grade.innerHTML = ciclo
          .map(
            (t, i) =>
              `<button type="button" class="rp-dia ${t === 'T' ? 'pos' : 'neg'}" data-dia="${i}">${
                serie ? `Dia ${i + 1}` : DIAS_SEMANA_PT[i]
              }<br>${t === 'T' ? 'Trab.' : 'Folga'}</button>`
          )
          .join('');
      };
      grade.onclick = (e) => {
        const btn = e.target.closest('[data-dia]');
        if (!btn) return;
        const i = Number(btn.dataset.dia);
        const ciclo = oculto.value.split(',');
        ciclo[i] = ciclo[i] === 'T' ? 'F' : 'T';
        oculto.value = ciclo.join(',');
        sync();
      };
      form.querySelectorAll('[data-preset]').forEach((btn) => {
        btn.onclick = () => {
          modoOculto.value = btn.dataset.preset === 'TP' ? 'serie' : 'semana';
          oculto.value = (btn.dataset.preset === 'TP' ? ['T', 'F'] : ['T', 'T', 'T', 'T', 'T', 'F', 'F']).join(',');
          sync();
        };
      });
      sync();
    },
    async onSubmit(form) {
      const modo = form.elements.modo.value;
      const ini = valor(form, 'inicio');
      const fimV = valor(form, 'fim');
      if (!fimV) throw new Error(modo === 'serie' ? 'Informe a data limite.' : 'Informe um período válido.');
      if (modo === 'semana' && (!ini || fimV < ini)) throw new Error('Informe um período válido (Até não pode ser antes de De).');
      state.padraoTrabIni = modo === 'serie' ? '' : ini;
      state.padraoTrabFim = fimV;
      state.padraoTrabCiclo = valor(form, 'ciclo');
      state.padraoTrabModo = modo;
      state.padraoTrabIgnorarFerias = marcado(form, 'ignorar_ferias');
      salvarPreferencia('padraoTrabIni', state.padraoTrabIni);
      salvarPreferencia('padraoTrabFim', fimV);
      salvarPreferencia('padraoTrabCiclo', state.padraoTrabCiclo);
      salvarPreferencia('padraoTrabModo', modo);
      salvarPreferencia('padraoTrabIgnorarFerias', state.padraoTrabIgnorarFerias ? '1' : '0');
      state.pincel = 'PADRAO_TRAB';
      limparPrevia();
      renderLegenda();
    },
  });
}

// Aplica o padrão configurado a um colaborador. Modo "semana" (TC): ciclo alinhado ao dia da semana, entre
// "De" e "Até". Modo "serie" (TP): ciclo corrido a partir de `dataClicada`, sem olhar o dia da semana, até a
// data limite. Aplica na hora (otimista) e manda pro servidor em segundo plano; erro desfaz e recarrega.
// `jaFeitas` evita reaplicar a mesma linha várias vezes no mesmo arraste (um mouseover por célula).
async function aplicarPadraoTrabalho(colaboradorId, dataClicada, jaFeitas) {
  if (jaFeitas?.has(colaboradorId)) return;
  jaFeitas?.add(colaboradorId);
  const c = porId(state.colaboradores, colaboradorId);
  const serie = state.padraoTrabModo === 'serie';
  const ini = serie ? dataClicada : state.padraoTrabIni;
  const fim = state.padraoTrabFim;
  if (!c || !ini || !fim || fim < ini) return;
  if (!c.turno_id) {
    toast(`${c.nome} não tem turno cadastrado.`, true);
    return;
  }
  const ciclo = state.padraoTrabCiclo.split(',');
  const dias = Math.round((Date.parse(`${fim}T00:00:00Z`) - Date.parse(`${ini}T00:00:00Z`)) / 86400000) + 1;
  if (dias < 1 || dias > 370) return;
  const lista = state.escala.celulas;
  // Dias de folga de banco ficam como estão (fixos) — o padrão pula esses dias; o servidor também.
  // Com "Ignorar férias" ligado, dias de Férias (manual ou PJ) também ficam fixos — o padrão segue o plano
  // nos outros dias, mas não sobrescreve quem está de férias.
  const tiposFixos = state.padraoTrabIgnorarFerias
    ? ['FOLGA_BANCO', 'FERIAS', 'FERIAS_PJ']
    : ['FOLGA_BANCO'];
  const diasFixos = new Set(
    lista.filter((x) => x.colaborador_id === c.id && tiposFixos.includes(x.tipo)).map((x) => x.data)
  );
  const celulas = Array.from({ length: dias }, (_, i) => {
    const data = somarDias(ini, i);
    const trabalho = (serie ? ciclo[i % ciclo.length] : ciclo[(diaSemana(data) + 6) % 7]) === 'T';
    return { colaborador_id: c.id, data, tipo: trabalho ? 'TURNO' : 'FOLGA', turno_id: trabalho ? c.turno_id : null };
  }).filter((cel) => !diasFixos.has(cel.data));
  if (!celulas.length) return;
  // Atualização otimista: pinta na hora, igual aos outros pincéis; o PUT roda em segundo plano.
  for (const cel of celulas) {
    const i = lista.findIndex((x) => x.colaborador_id === cel.colaborador_id && x.data === cel.data);
    if (i >= 0) lista.splice(i, 1);
    lista.push(cel);
  }
  renderGrade();
  try {
    await api('PUT', '/escala/lote', { celulas });
  } catch (err) {
    toast(err.message, true);
    await carregarEscala();
  }
}


// ----- prévia da série: esmaece na linha os dias que o clique vai preencher -----
let celulaPrevia = null;

function limparPrevia() {
  document.querySelectorAll('td.sa-cell.previa').forEach((td) => {
    td.classList.remove('previa', 'previa-folga');
    delete td.dataset.previa;
  });
  celulaPrevia = null;
}

function mostrarPrevia(td, padrao) {
  if (td === celulaPrevia) return;
  limparPrevia();
  const serie = lerSerie(padrao);
  if (!serie.length) return;
  celulaPrevia = td;
  const linha = td.closest('tr');
  serie.forEach((h, i) => {
    const alvo = linha.querySelector(`td.sa-cell[data-d="${somarDias(td.dataset.d, i)}"]`);
    if (!alvo) return; // dia fora do mês exibido (a série continua no mês seguinte)
    alvo.classList.add('previa');
    alvo.classList.toggle('previa-folga', h === null);
    alvo.dataset.previa = h === null ? 'folga' : fmtHoras(h);
  });
}

// Aplica a série a partir do dia clicado. `fixa` = série da torre (o servidor usa a cadastrada);
// senão envia a série configurável do pincel.
async function aplicarSerie(td, padrao, { fixa = false } = {}) {
  const torreId = Number(td.dataset.t);
  const colaboradorId = Number(td.dataset.c);
  const inicio = td.dataset.d;
  // Atualização otimista; o servidor aplica a série inteira (inclusive dias do mês seguinte).
  const lista = state.escala.sobreaviso;
  lerSerie(padrao).forEach((h, i) => {
    const data = somarDias(inicio, i);
    const j = lista.findIndex((s) => s.torre_id === torreId && s.data === data && s.colaborador_id === colaboradorId);
    if (j >= 0) lista.splice(j, 1);
    // Dia de folga da série fica marcado como folga (vermelho).
    lista.push({ torre_id: torreId, data, colaborador_id: colaboradorId, horas: h, tipo: h === null ? 'FOLGA' : '' });
  });
  limparPrevia();
  renderGrade();
  try {
    await api('POST', '/sobreaviso/serie', {
      torre_id: torreId,
      colaborador_id: colaboradorId,
      inicio,
      ...(fixa ? {} : { padrao }),
    });
  } catch (e) {
    toast(e.message, true);
    carregarEscala();
  }
}

// Lança/atualiza as horas de um colaborador no sobreaviso da torre/dia, ou remove (remover: true).
// tipo FOLGA/FERIAS marca o dia como folga/férias no sobreaviso (sem horas).
async function aplicarSobreaviso(torreId, data, colaboradorId, { horas = null, remover = false, tipo = '' } = {}) {
  const lista = state.escala.sobreaviso;
  const i = lista.findIndex((s) => s.torre_id === torreId && s.data === data && s.colaborador_id === colaboradorId);
  if (tipo) horas = null;
  if (remover) {
    if (i < 0) return;
    lista.splice(i, 1);
  } else {
    if (i >= 0 && lista[i].horas === horas && (lista[i].tipo || '') === tipo) return;
    if (i >= 0) Object.assign(lista[i], { horas, tipo });
    else lista.push({ torre_id: torreId, data, colaborador_id: colaboradorId, horas, tipo });
  }
  renderGrade();
  try {
    await api('PUT', '/sobreaviso', { torre_id: torreId, data, colaborador_id: colaboradorId, horas, remover, tipo });
  } catch (e) {
    toast(e.message, true);
    carregarEscala();
  }
}

let pintando = false;
document.addEventListener('mouseup', () => (pintando = false));
// Linhas (colaborador_id) já aplicadas no arraste atual do pincel Padrão de trabalho — evita reaplicar a
// mesma linha a cada célula sob o mouse.
const linhasPadraoDrag = new Set();

// Série que o pincel ativo aplicaria nessa célula de sobreaviso ('' = nenhuma).
function serieDoPincel(td) {
  if (state.pincel === 'SERIE') return porId(state.torres, Number(td.dataset.t))?.padrao_sobreaviso || '';
  if (state.pincel === 'SA') return state.serieSA;
  return '';
}
const pincelSAPontual = () => state.pincel === 'SA' && lerSerie(state.serieSA).length === 1;
const horasPontuais = () => lerSerie(state.serieSA).find((h) => h !== null) ?? 8;

// Aplica o pincel ativo numa célula (clique ou arraste): trabalho/folga/férias nas linhas de escala;
// Sobreaviso de 1 dia nas linhas de sobreaviso. "Folga", "Férias" e "Limpar" valem para as duas
// (no sobreaviso, Folga/Férias marcam o dia no lugar das horas e Limpar apaga).
function pintar(td) {
  if (td.matches('td.cell')) {
    if (state.pincel === 'PADRAO_TRAB') aplicarPadraoTrabalho(Number(td.dataset.c), td.dataset.d, linhasPadraoDrag);
    else if (state.pincel !== 'SA') aplicarCelula(Number(td.dataset.c), td.dataset.d, state.pincel);
    return;
  }
  const args = [Number(td.dataset.t), td.dataset.d, Number(td.dataset.c)];
  if (pincelSAPontual()) {
    const h = lerSerie(state.serieSA)[0];
    aplicarSobreaviso(...args, h === null ? { remover: true } : { horas: h });
  } else if (state.pincel === 'FOLGA' || state.pincel === 'FERIAS') aplicarSobreaviso(...args, { tipo: state.pincel });
  else if (state.pincel === '') aplicarSobreaviso(...args, { remover: true });
}

// Grava a nova ordem de um grupo (ids na ordem desejada). Atualiza a tela na hora; em caso de erro, recarrega.
const semAnimacao = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Posição vertical de cada linha da escala (por colaborador), para animar a troca de lugar.
function posicoesLinhas() {
  const pos = new Map();
  document.querySelectorAll('#grid tr[data-colab]').forEach((tr) => pos.set(tr.dataset.colab + '|' + tr.dataset.grupo, tr.getBoundingClientRect().top));
  return pos;
}

// As linhas deslizam da posição antiga para a nova; a linha movida pisca em destaque.
function animarLinhas(antes, movido) {
  const linhas = [...document.querySelectorAll('#grid tr[data-colab]')];
  const destaque = linhas.find((tr) => Number(tr.dataset.colab) === movido);
  if (destaque) {
    destaque.classList.add('recem-movida');
    setTimeout(() => destaque.classList.remove('recem-movida'), 1200);
  }
  if (semAnimacao()) return;
  for (const tr of linhas) {
    const de = antes.get(tr.dataset.colab + '|' + tr.dataset.grupo);
    const delta = de === undefined ? 0 : de - tr.getBoundingClientRect().top;
    if (!delta) continue;
    tr.style.transition = 'none';
    tr.style.transform = `translateY(${delta}px)`;
    requestAnimationFrame(() => {
      tr.style.transition = 'transform .28s cubic-bezier(.2, .8, .2, 1)';
      tr.style.transform = '';
    });
    tr.addEventListener('transitionend', () => (tr.style.transition = ''), { once: true });
  }
}

async function salvarOrdemEscala(ids, movido) {
  const antes = posicoesLinhas();
  ids.forEach((id, i) => {
    const c = porId(state.colaboradores, id);
    if (c) c.ordem_escala = i + 1;
  });
  renderGrade();
  animarLinhas(antes, movido);
  try {
    await api('PUT', '/escala/ordem', { ids });
  } catch (err) {
    toast(err.message, true);
    await carregarBase();
    renderGrade();
  }
}

function ligarEventosGrade() {
  const wrap = $('#grid');
  const alvo = (e) => e.target.closest('td.cell, td.sa-cell');
  // Séries (fixa, ou Sobreaviso com mais de 1 dia) são aplicadas no clique, não no arraste.
  const aplicaNoClique = () => state.pincel === 'SERIE' || (state.pincel === 'SA' && !pincelSAPontual());

  wrap.addEventListener('mousedown', (e) => {
    if (!podeEditarEscala()) return;
    const td = alvo(e);
    if (!td || state.pincel === null || aplicaNoClique() || e.button !== 0) return;
    if (state.pincel === 'PADRAO_TRAB' && !state.padraoTrabFim) {
      toast('Configure o padrão no ⚙ antes de aplicar.', true);
      return;
    }
    linhasPadraoDrag.clear();
    e.preventDefault();
    pintando = true;
    pintar(td);
  });
  wrap.addEventListener('mouseover', (e) => {
    if (!podeEditarEscala()) return;
    if (pintando) {
      const td = alvo(e);
      if (td) pintar(td);
      return;
    }
    // Prévia esmaecida da série a partir do dia sob o mouse.
    const sa = e.target.closest('td.sa-cell');
    const padrao = sa && aplicaNoClique() ? serieDoPincel(sa) : '';
    if (padrao) mostrarPrevia(sa, padrao);
    else if (celulaPrevia) limparPrevia();
  });
  wrap.addEventListener('mouseleave', limparPrevia);

  // Arrastar pela alça ⠿ muda a ordem da linha dentro do próprio grupo (só admins).
  let arrasto = null;
  const limparMarcas = () => {
    wrap.classList.remove('em-arrasto');
    wrap
      .querySelectorAll('.drop-acima, .drop-abaixo, .arrastando, .mesmo-grupo')
      .forEach((tr) => tr.classList.remove('drop-acima', 'drop-abaixo', 'arrastando', 'mesmo-grupo'));
  };
  wrap.addEventListener('dragstart', (e) => {
    const alca = e.target.closest?.('.arrastar');
    if (!alca || !podeEditarEscala()) return;
    const tr = alca.closest('tr');
    // Quando a linha tem subgrupo (faixa lateral por turno de FDS dentro do bloco de torre), a cor também
    // trava o arraste: só pode reordenar dentro da mesma faixa colorida, não entre cores diferentes.
    arrasto = { id: Number(tr.dataset.colab), grupo: tr.dataset.grupo, subgrupo: tr.dataset.subgrupo || '' };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(arrasto.id));
    // Imagem do arraste: um cartão com o nome, em vez da linha inteira da tabela.
    const cartao = document.createElement('div');
    cartao.className = 'cartao-arrasto';
    cartao.textContent = `⠿ ${porId(state.colaboradores, arrasto.id)?.nome || ''}`;
    document.body.append(cartao);
    e.dataTransfer.setDragImage?.(cartao, 16, 16);
    setTimeout(() => cartao.remove(), 0);
    // Destaca a linha arrastada e o grupo onde ela pode cair; o resto da tabela fica apagado.
    requestAnimationFrame(() => {
      tr.classList.add('arrastando');
      wrap.classList.add('em-arrasto');
      wrap
        .querySelectorAll(
          arrasto.subgrupo
            ? `tr[data-grupo="${arrasto.grupo}"][data-subgrupo="${arrasto.subgrupo}"]`
            : `tr[data-grupo="${arrasto.grupo}"]`
        )
        .forEach((x) => x.classList.add('mesmo-grupo'));
    });
  });
  const linhaAlvo = (e) => {
    const tr = e.target.closest?.('tr[data-grupo]');
    return arrasto &&
      tr &&
      tr.dataset.grupo === arrasto.grupo &&
      (tr.dataset.subgrupo || '') === arrasto.subgrupo &&
      Number(tr.dataset.colab) !== arrasto.id
      ? tr
      : null;
  };
  wrap.addEventListener('dragover', (e) => {
    const tr = linhaAlvo(e);
    if (!tr) return;
    e.preventDefault();
    const r = tr.getBoundingClientRect();
    const acima = e.clientY < r.top + r.height / 2;
    wrap.querySelectorAll('.drop-acima, .drop-abaixo').forEach((x) => x !== tr && x.classList.remove('drop-acima', 'drop-abaixo'));
    tr.classList.toggle('drop-acima', acima);
    tr.classList.toggle('drop-abaixo', !acima);
  });
  wrap.addEventListener('drop', (e) => {
    const tr = linhaAlvo(e);
    if (!tr) return;
    e.preventDefault();
    const acima = tr.classList.contains('drop-acima');
    const ids = [...wrap.querySelectorAll(`tr[data-grupo="${arrasto.grupo}"]`)].map((x) => Number(x.dataset.colab)).filter((id) => id !== arrasto.id);
    const pos = ids.indexOf(Number(tr.dataset.colab)) + (acima ? 0 : 1);
    ids.splice(pos, 0, arrasto.id);
    const movido = arrasto.id;
    arrasto = null;
    limparMarcas();
    salvarOrdemEscala(ids, movido);
  });
  wrap.addEventListener('dragend', () => {
    arrasto = null;
    limparMarcas();
  });

  wrap.addEventListener('click', (e) => {
    // #grid é reaproveitado pela aba Extraordinária (renderGradeExtra manda nela via wrap.onclick) — sem
    // essa trava, clicar num filtro ▾ da grade da Extraordinária também disparava a lógica da escala normal.
    if (state.agrupar === 'extra') return;
    // Clique na faixa lateral: destaca só as linhas daquele grupo (mesma cor), o resto fica em transparência.
    // Clicar de novo no mesmo grupo (ou numa faixa vazia) remove o destaque.
    const lado = e.target.closest('td.group-side');
    if (lado) {
      const tr = lado.closest('tr');
      const tabela = lado.closest('table');
      const grupo = tr?.dataset.grupo;
      if (tabela && grupo) {
        const subgrupo = tr.dataset.subgrupo || '';
        const indice = [...wrap.querySelectorAll('table')].indexOf(tabela);
        const jaAtivo = destaqueGrade && destaqueGrade.indice === indice && destaqueGrade.grupo === grupo && destaqueGrade.subgrupo === subgrupo;
        destaqueGrade = jaAtivo ? null : { indice, grupo, subgrupo };
        aplicarDestaqueGrade();
      }
      return;
    }
    const bf = e.target.closest('[data-filtro]');
    if (bf) {
      const chave = bf.dataset.filtro;
      const mesaKey = bf.dataset.mesa;
      // Agrupamento "Mesa": filtro é por quadro (state.filtrosMesa[mesaKey]), e as opções mostradas vêm só
      // de quem está naquele quadro; fora dele, é o filtro global de sempre (state.filtrosEscala).
      const filtros = mesaKey !== undefined ? (state.filtrosMesa[mesaKey] ??= {}) : state.filtrosEscala;
      let universo = state.colaboradores.filter((c) => naEscalaNoMes(c, state.mes));
      if (mesaKey !== undefined) {
        universo = universo.filter((c) => (mesaKey === 'sem' ? !c.mesa_ids?.length : c.mesa_ids?.includes(Number(mesaKey))));
      }
      const base = universo.filter((c) => passaFiltros(c, COLUNAS_ESCALA, filtros, chave));
      return abrirFiltro(bf, {
        titulo: COLUNAS_ESCALA[chave].rotulo,
        valores: base.map(COLUNAS_ESCALA[chave].valor),
        selecionados: filtros[chave],
        aoAplicar(sel) {
          if (sel) filtros[chave] = sel;
          else delete filtros[chave];
          renderGrade();
        },
      });
    }
    if (!podeEditarEscala()) return;
    if (aplicaNoClique()) {
      const td = e.target.closest('td.sa-cell');
      if (!td) return;
      const padrao = serieDoPincel(td);
      if (padrao) aplicarSerie(td, padrao, { fixa: state.pincel === 'SERIE' });
      else toast('Esta torre não tem série fixa. Defina em Cadastros → Torres.', true);
      return;
    }
    if (state.pincel !== null) return;
    const td = e.target.closest('td.cell');
    if (td) {
      const c = porId(state.colaboradores, Number(td.dataset.c));
      const data = td.dataset.d;
      const titulo = `<div class="hd">${esc(c.nome)} · ${data.split('-').reverse().join('/')}</div>`;
      abrirPopover(td, titulo + opcoesCelula(), (v) => aplicarCelula(c.id, data, v));
      return;
    }
    const sa = e.target.closest('td.sa-cell');
    if (sa) {
      // Sem pincel: clique alterna o dia (lança com as horas do pincel Sobreaviso / remove).
      const torreId = Number(sa.dataset.t);
      const colaboradorId = Number(sa.dataset.c);
      const data = sa.dataset.d;
      const existe = state.escala.sobreaviso.some(
        (x) => x.torre_id === torreId && x.data === data && x.colaborador_id === colaboradorId
      );
      aplicarSobreaviso(torreId, data, colaboradorId, existe ? { remover: true } : { horas: horasPontuais() });
    }
  });
}

// =====================================================================
// DASHBOARD
// =====================================================================

// Situação de cada colaborador no dia (dia sem lançamento = folga, como na escala).
const SITUACOES = [
  { id: 'TURNO', nome: 'Em serviço', cor: '#3fa35b' },
  { id: 'FOLGA', nome: 'Folga', cor: '#d9534f' },
  { id: 'FERIAS', nome: 'Férias', cor: '#4a8fd6' },
  { id: 'ATESTADO', nome: 'Atestado', cor: '#d9a520' },
];

function viewDashboard() {
  state.dashData = state.dashData || hojeStr();
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Dashboard</h1><p>Equipe por torre: total geral e situação no dia escolhido.</p></div>
      <div class="head-actions">
        <label class="dash-dia">Dia <input type="date" id="dash-data" value="${state.dashData}"></label>
        <button id="dash-hoje">Hoje</button>
        <button id="dash-compensacao" title="Texto com as folgas de compensação (banco de horas) para compartilhar">🗓 Folgas de compensação</button>
      </div>
    </div>
    <div id="dash"><div class="empty">Carregando…</div></div>`;
  $('#dash-compensacao').onclick = dialogFolgasCompensacao;
  $('#dash-data').onchange = (e) => {
    if (!e.target.value) return;
    state.dashData = e.target.value;
    carregarDashboard();
  };
  $('#dash-hoje').onclick = () => {
    state.dashData = hojeStr();
    $('#dash-data').value = state.dashData;
    carregarDashboard();
  };
  carregarDashboard();
}

// Planejamento de folgas de compensação: as células FOLGA_BANCO (roxas, agendadas pelo Banco de Horas) no
// período escolhido, uma linha por pessoa com as datas, no formato usado para compartilhar no grupo.
const MAX_MESES_COMPENSACAO = 6;

async function textoFolgasCompensacao(de, ate) {
  const meses = [];
  for (let m = de.slice(0, 7); m <= ate.slice(0, 7) && meses.length < MAX_MESES_COMPENSACAO; m = somarMes(m, 1)) meses.push(m);
  const escalas = await Promise.all(meses.map((m) => api('GET', `/escala?mes=${m}`)));
  const porPessoa = new Map();
  const incluir = (id, data, sufixo = '') => {
    if (data < de || data > ate) return;
    if (!porPessoa.has(id)) porPessoa.set(id, []);
    porPessoa.get(id).push({ data, sufixo });
  };
  for (const x of escalas.flatMap((e) => e.celulas)) if (x.tipo === 'FOLGA_BANCO') incluir(x.colaborador_id, x.data);
  // Parcial: "05/11 (1h entrada)".
  for (const x of escalas.flatMap((e) => e.compensacoes || [])) {
    incluir(x.colaborador_id, x.data, ` (${fmtHoras(x.horas)} ${x.momento === 'ENTRADA' ? 'entrada' : 'saída'})`);
  }
  // Ordem: pela primeira folga; empate por nome.
  const linhas = [...porPessoa]
    .map(([id, itens]) => ({ nome: porId(state.colaboradores, id)?.nome || `#${id}`, itens: itens.sort((a, b) => a.data.localeCompare(b.data)) }))
    .sort((a, b) => a.itens[0].data.localeCompare(b.itens[0].data) || a.nome.localeCompare(b.nome, 'pt-BR'))
    .map(({ nome, itens }) => `* ${nome.toUpperCase()}: ${itens.map(({ data: d, sufixo }) => `${d.slice(8)}/${d.slice(5, 7)}${sufixo}`).join(', ')}`);
  return ['🚨 *PESSOAL ATENÇÃO A ESCALA DE COMPENSAÇÃO* 🚨', ...(linhas.length ? linhas : ['* Nenhuma folga de compensação no período.'])].join('\n');
}

function dialogFolgasCompensacao() {
  const de = state.dashData || hojeStr();
  const fimMesSeguinte = (() => {
    const [a, m] = somarMes(de.slice(0, 7), 1).split('-').map(Number);
    return `${a}-${pad(m)}-${pad(new Date(a, m, 0).getDate())}`;
  })();
  abrirDialog({
    titulo: 'Folgas de compensação',
    confirmar: '⧉ Copiar',
    corpo: `
      <div class="row">
        <label class="field"><span>De</span><input type="date" name="de" value="${de}"></label>
        <label class="field"><span>Até</span><input type="date" name="ate" value="${fimMesSeguinte}"></label>
      </div>
      <label class="field"><span>Texto</span><textarea name="texto" rows="10" readonly class="texto-compartilhar">Carregando…</textarea></label>
      <p class="hint">Folgas agendadas pelo Banco de Horas (roxas na escala). Período de até ${MAX_MESES_COMPENSACAO} meses.</p>`,
    async onSubmit(form) {
      try {
        await navigator.clipboard.writeText(form.elements.texto.value);
      } catch {
        throw new Error('Não foi possível copiar. Selecione o texto e copie manualmente.');
      }
      toast('Folgas de compensação copiadas.');
    },
    aoAbrir(form) {
      const atualizar = async () => {
        const [d, a] = [form.elements.de.value, form.elements.ate.value];
        const area = form.elements.texto;
        if (!d || !a || a < d) {
          area.value = 'Escolha um período válido.';
          return;
        }
        area.value = 'Carregando…';
        try {
          area.value = await textoFolgasCompensacao(d, a);
        } catch (e) {
          area.value = '';
          toast(e.message, true);
        }
      };
      form.elements.de.onchange = atualizar;
      form.elements.ate.onchange = atualizar;
      atualizar();
    },
  });
}

// Fim de semana do card "Próximo final de semana": o que está em andamento (se o dia for sábado/domingo)
// ou o próximo sábado e domingo a partir do dia escolhido.
function proximoFimDeSemana(data) {
  const w = diaSemana(data);
  const sab = w === 6 ? data : w === 0 ? somarDias(data, -1) : somarDias(data, 6 - w);
  return [sab, somarDias(sab, 1)];
}

async function carregarDashboard() {
  const data = state.dashData;
  try {
    const fds = proximoFimDeSemana(data);
    // O fim de semana pode cair em outro mês: busca todos os meses envolvidos.
    const meses = [...new Set([data, ...fds].map((x) => x.slice(0, 7)))];
    const [escala, ...outros] = await Promise.all(meses.map((m) => api('GET', `/escala?mes=${m}`)));
    const todos = [escala, ...outros];
    const celulasFds = todos.flatMap((e) => e.celulas).filter((x) => fds.includes(x.data));
    const sobreavisoFds = todos.flatMap((e) => e.sobreaviso).filter((x) => fds.includes(x.data));
    if (data === state.dashData && $('#dash')) renderDashboard(escala, { dias: fds, celulas: celulasFds, sobreaviso: sobreavisoFds });
  } catch (e) {
    toast(e.message, true);
  }
}

// Gráfico de barras horizontais empilhadas. linhas: [{ rotulo, valores: { serieId: n } }].
// Cada linha pode ter a própria cor (l.cor), ex.: a cor da torre; legenda: false esconde a legenda;
// percentual: número total de referência para mostrar "n · x%" ao lado de cada barra.
function graficoBarras({ titulo, subtitulo, linhas, series, legenda, percentual }) {
  const pct = (n) => (percentual ? ` <span class="muted pct">${(Math.round((n / percentual) * 1000) / 10).toLocaleString('pt-BR')}%</span>` : '');
  const total = (l) => series.reduce((n, s) => n + (l.valores[s.id] || 0), 0);
  const max = Math.max(1, ...linhas.map(total));
  const usadas = series.filter((s) => linhas.some((l) => l.valores[s.id]));
  const barras = linhas
    .map((l) => {
      const segs = usadas
        .filter((s) => l.valores[s.id])
        .map((s) => {
          const n = l.valores[s.id];
          return `<span class="barra-seg" style="--c:${esc(l.cor || s.cor)}; width:${(n / max) * 100}%" title="${esc(s.nome)}: ${n}">${
            n / max >= 0.07 ? n : ''
          }</span>`;
        })
        .join('');
      return `<div class="barra-linha"><div class="barra-rotulo">${l.rotulo}</div><div class="barra-trilho">${segs}</div><strong class="barra-total">${total(l)}${pct(total(l))}</strong></div>`;
    })
    .join('');
  return `<section class="card grafico ${percentual ? 'com-pct' : ''}">
      <h2>${esc(titulo)}</h2>${subtitulo ? `<p class="muted">${esc(subtitulo)}</p>` : ''}
      ${linhas.length ? barras : '<div class="empty">Sem colaboradores na escala.</div>'}
      ${legenda === false ? '' : `<div class="legenda-graf">${usadas.map((s) => `<span><i style="--c:${esc(s.cor)}"></i>${esc(s.nome)}</span>`).join('')}</div>`}
    </section>`;
}

function renderDashboard(escala, fds) {
  const data = state.dashData;
  const equipe = state.colaboradores.filter((c) => naEscalaNoMes(c, data.slice(0, 7)));
  const cel = new Map(escala.celulas.filter((x) => x.data === data).map((x) => [x.colaborador_id, x]));
  // FOLGA_BANCO conta como folga e FERIAS_PJ como férias aqui (cor própria só na escala, não no dashboard).
  const situacao = (c) => {
    const t = cel.get(c.id)?.tipo || 'FOLGA';
    if (t === 'FOLGA_BANCO') return 'FOLGA';
    if (t === 'FERIAS_PJ') return 'FERIAS';
    return t;
  };

  // Torres na ordem do cadastro; quem não tem torre vai num grupo à parte.
  const grupos = state.torres
    .map((t) => ({ rotulo: tagTorre(t), codigo: t.codigo, cor: t.cor, membros: equipe.filter((c) => c.torre_id === t.id) }))
    .filter((g) => g.membros.length);
  const semTorre = equipe.filter((c) => !porId(state.torres, c.torre_id));
  if (semTorre.length) grupos.push({ rotulo: '<span class="muted">Sem torre</span>', codigo: 'Sem torre', cor: '#9ca3af', membros: semTorre });

  const contar = (membros, chave) =>
    membros.reduce((acc, c) => {
      const k = chave(c);
      acc[k] = (acc[k] || 0) + 1;
      return acc;
    }, {});
  // Equipe por turno: total de cada turno (na ordem da escala) e o percentual sobre o total da equipe.
  const GERAL = [{ id: 'geral', nome: 'Colaboradores', cor: '#2563eb' }];
  const porCodigo = (x, y) => x.codigo.localeCompare(y.codigo, 'pt-BR', { numeric: true });
  const porTurno = [...state.turnos]
    .sort(
      (x, y) =>
        ORDEM_PADRAO.indexOf(x.padrao) - ORDEM_PADRAO.indexOf(y.padrao) ||
        (x.padrao === '12x36' ? porCodigo(x, y) : x.inicio.localeCompare(y.inicio) || porCodigo(x, y))
    )
    .map((t) => ({ rotulo: tagTurno(t), cor: t.cor, valores: { geral: equipe.filter((c) => c.turno_id === t.id).length } }));
  const semTurno = equipe.filter((c) => !porId(state.turnos, c.turno_id)).length;
  if (semTurno) porTurno.push({ rotulo: '<span class="muted">Sem turno</span>', cor: '#9ca3af', valores: { geral: semTurno } });
  const porSituacao = grupos.map((g) => ({ rotulo: g.rotulo, valores: contar(g.membros, situacao) }));

  const [a, m, d] = data.split('-');
  const rotuloDia = `${SEMANA_ABREV[diaSemana(data)]} ${d}/${m}/${a}${data === hojeStr() ? ' (hoje)' : ''}`;

  // Listas do dia: quem trabalha (pelo horário do turno lançado, depois nome) e quem está fora.
  const ordemTorre = new Map(state.torres.map((t, i) => [t.id, i]));
  const turnoDe = (c) => porId(state.turnos, cel.get(c.id)?.turno_id);
  const porHorario = (x, y) =>
    (turnoDe(x)?.inicio || '99').localeCompare(turnoDe(y)?.inicio || '99') || x.nome.localeCompare(y.nome, 'pt-BR');
  const porTorreNome = (x, y) =>
    (ordemTorre.get(x.torre_id) ?? 999) - (ordemTorre.get(y.torre_id) ?? 999) || x.nome.localeCompare(y.nome, 'pt-BR');
  const pessoa = (c, detalhe) =>
    `<li><span class="nome" title="${esc(c.nome)}">${esc(c.nome)}</span>${
      detalhe ? `<span class="muted det">${esc(detalhe)}</span>` : ''
    }</li>`;
  // Cada lista é subdividida por torre (na ordem do cadastro); quem não tem torre vai por último.
  const porTorreDaLista = (membros) => {
    const blocos = state.torres
      .map((t) => ({ rotulo: tagTorre(t), membros: membros.filter((c) => c.torre_id === t.id) }))
      .filter((b) => b.membros.length);
    const sem = membros.filter((c) => !porId(state.torres, c.torre_id));
    if (sem.length) blocos.push({ rotulo: '<span class="muted">Sem torre</span>', membros: sem });
    return blocos;
  };
  const lista = (titulo, cor, membros, detalhe, vazio) =>
    `<h3 style="--c:${cor}"><i></i>${titulo} <span class="muted">(${membros.length})</span></h3>${
      membros.length
        ? porTorreDaLista(membros)
            .map(
              (b) =>
                `<div class="dash-subtorre">${b.rotulo} <span class="muted">(${b.membros.length})</span></div><ul class="dash-pessoas">${b.membros
                  .map((c) => pessoa(c, detalhe(c)))
                  .join('')}</ul>`
            )
            .join('')
        : `<p class="muted vazio">${vazio}</p>`
    }`;
  const trabalhando = equipe.filter((c) => situacao(c) === 'TURNO').sort(porHorario);
  const folga = equipe.filter((c) => situacao(c) === 'FOLGA').sort(porTorreNome);
  const ausentes = equipe.filter((c) => ['FERIAS', 'FERIAS_PJ', 'ATESTADO'].includes(situacao(c))).sort(porTorreNome);
  const fdsCard = cardFimDeSemana(fds, grupos);

  $('#dash').innerHTML = `
    <div class="dash-layout">
      <section class="card dash-dia-lista">
        <h2>${esc(rotuloDia)}</h2>
        <div class="dash-sub-folga">${lista('Folga', '#d9534f', folga, () => '', 'Ninguém de folga.')}</div>
        ${lista('Trabalhando', '#3fa35b', trabalhando, (c) => horarioDoTurno(turnoDe(c)), 'Ninguém em serviço.')}
        ${ausentes.length ? lista('Férias / Atestado', '#4a8fd6', ausentes, (c) => AUSENCIAS[situacao(c)].nome, '') : ''}
      </section>
      <div class="dash-graficos">
        ${graficoBarras({
          titulo: 'Equipe por turno',
          subtitulo: `Colaboradores ativos na escala · % sobre o total (${equipe.length})`,
          linhas: porTurno.filter((l) => l.valores.geral),
          series: GERAL,
          legenda: false,
          percentual: equipe.length,
        })}
        ${graficoBarras({ titulo: 'Situação por torre', subtitulo: rotuloDia, linhas: porSituacao, series: SITUACOES })}
        <section class="card grafico"><h2>Colaboradores ativos</h2><p class="muted">Total na escala, por torre</p><div class="dash-torres">${grupos
          .map(
            (g) =>
              `<div class="card torre-card" style="--c:${esc(g.cor)}"><div class="tt">${g.rotulo}</div><div class="v">${
                g.membros.length
              }</div><div class="muted r">colaboradores</div></div>`
          )
          .join('')}</div></section>
        ${fdsCard.html}
      </div>
    </div>`;
  $('#copiar-fds').onclick = async () => {
    try {
      await navigator.clipboard.writeText(fdsCard.texto);
      toast('Escala do fim de semana copiada.');
    } catch {
      toast('Não foi possível copiar. Copie manualmente.', true);
    }
  };
}

// Card "Escala para esse final de semana": por torre, quem trabalha no sábado ou no domingo, com turno e
// horário em cada nome. Só o 12x36 muda de turno de um dia pro outro, então só ele ganha "SÁB"/"DOM" antes
// do horário e pode aparecer em duas linhas; os demais turnos (iguais no fim de semana inteiro) ficam numa só.
function cardFimDeSemana({ dias, celulas, sobreaviso }, grupos) {
  const rotulo = (d) => `${SEMANA_ABREV[diaSemana(d)]} ${d.slice(8)}/${d.slice(5, 7)}`;
  const diaAbrev = (d) => SEMANA_ABREV[diaSemana(d)];
  const item = (prefixo, nome) => `<li><strong>${esc(prefixo)}</strong> - ${esc(nome.toUpperCase())}</li>`;
  const linhaTexto = (prefixo, nome) => `* ${prefixo} - ${nome.toUpperCase()}`;
  const bloco = (titulo, itens) => `<h4>${titulo}</h4><ul class="fds-lista">${itens.join('')}</ul>`;

  // Turno de cada colaborador em cada dia do fim de semana (sábado e domingo).
  const turnoNoDia = dias.map((d) => {
    const cel = new Map(celulas.filter((x) => x.data === d && x.tipo === 'TURNO').map((x) => [x.colaborador_id, x]));
    return (colaboradorId) => porId(state.turnos, cel.get(colaboradorId)?.turno_id);
  });
  // Uma ou duas linhas por pessoa: 12x36 vira "SÁB TPA · horário" + "DOM TPC · horário" (só os dias que trabalha);
  // os demais ficam numa linha só, sem o prefixo do dia (o mesmo turno vale os dois dias).
  const linhasDaPessoa = (c) => {
    const porDia = dias.map((d, i) => ({ d, turno: turnoNoDia[i](c.id) })).filter((x) => x.turno);
    if (!porDia.length) return [];
    if (porDia.some((x) => x.turno.padrao === '12x36')) {
      return porDia.map(({ d, turno }) => ({ chave: d, texto: `${turno.codigo} · [${diaAbrev(d)} - ${horarioDoTurno(turno)}]` }));
    }
    const { d, turno } = porDia[0];
    return [{ chave: d, texto: `${turno.codigo} · ${horarioDoTurno(turno)}` }];
  };
  const gruposEscalados = grupos
    .map((g) => {
      const membros = g.membros
        .map((c) => ({ c, linhas: linhasDaPessoa(c) }))
        .filter((m) => m.linhas.length)
        .flatMap((m) => m.linhas.map((l) => ({ c: m.c, ...l })))
        .sort((a, b) => a.chave.localeCompare(b.chave) || a.texto.localeCompare(b.texto) || a.c.nome.localeCompare(b.c.nome, 'pt-BR'));
      return { g, membros };
    })
    .filter((x) => x.membros.length);
  const escalados = gruposEscalados.map(({ g, membros }) => bloco(g.rotulo, membros.map(({ c, texto }) => item(texto, c.nome)))).join('');

  // Sobreaviso: só as torres visíveis na escala; dias marcados como folga/férias não contam.
  const torresSA = state.torres
    .filter((t) => t.permite_sobreaviso && t.ativo && t.sobreaviso_visivel)
    .map((t) => {
      const ids = [...new Set(sobreaviso.filter((s) => s.torre_id === t.id && !s.tipo).map((s) => s.colaborador_id))];
      const pessoas = ids.map((id) => porId(state.colaboradores, id)).filter(Boolean).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
      return { t, pessoas };
    })
    .filter((x) => x.pessoas.length);
  const prefixoSA = (t) => (t.sobreaviso_inicio ? `${t.codigo} · ${horarioSobreaviso(t)}` : t.codigo);
  const sa = torresSA.map(({ t, pessoas }) => bloco(tagTorre(t), pessoas.map((c) => item(prefixoSA(t), c.nome)))).join('');

  const linhas = [
    'Escala para esse final de semana',
    `${rotulo(dias[0])} e ${rotulo(dias[1])}`,
    '',
    ...(gruposEscalados.length
      ? gruposEscalados.flatMap(({ g, membros }) => [g.codigo, ...membros.map(({ c, texto }) => linhaTexto(texto, c.nome)), ''])
      : ['Ninguém escalado.', '']),
  ];
  if (torresSA.length) {
    linhas.push('SOBREAVISO', '');
    for (const { t, pessoas } of torresSA) linhas.push(t.codigo, ...pessoas.map((c) => linhaTexto(prefixoSA(t), c.nome)), '');
  }
  const texto = linhas.join('\n').trim();

  return {
    texto,
    html: `<section class="card grafico dash-fds">
      <div class="dash-fds-head"><h2>Escala para esse final de semana</h2><button class="ghost" id="copiar-fds" title="Copiar para compartilhar">⧉ Copiar</button></div>
      <p class="muted">${rotulo(dias[0])} e ${rotulo(dias[1])}</p>
      ${escalados || '<p class="muted vazio">Ninguém escalado.</p>'}
      ${sa ? `<h3 class="fds-secao">Sobreaviso</h3>${sa}` : ''}
    </section>`,
  };
}

// =====================================================================
// COLABORADORES
// =====================================================================

function viewColaboradores() {
  const f = state.filtroColab;
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Colaboradores</h1><p>Clique em Editar para alterar a tabela inteira; nada é gravado até Salvar alterações. Marque linhas para editar em massa.</p></div>
      <div class="head-actions" id="acoes-tabela"></div>
    </div>
    <div class="toolbar">
      <input id="busca" type="search" placeholder="Buscar por nome, e-mail ou telefone…" value="${esc(f.busca)}" style="min-width:260px">
      <button class="ghost" id="limpar-filtros-colab" title="Remover filtros e ordenação das colunas" hidden>✕ Limpar filtros</button>
    </div>
    <div class="lote-bar" id="lote" hidden></div>
    <div class="card list-wrap" id="lista"></div>`;

  renderAcoesTabela();
  $('#busca').oninput = (e) => ((f.busca = e.target.value), renderColaboradores());
  $('#limpar-filtros-colab').onclick = () => {
    state.filtrosColab = {};
    state.ordemColab = { campo: '', dir: 1 };
    renderColaboradores();
  };
  renderColaboradores();
}

function passaFiltroColab(c, ignorar) {
  const b = state.filtroColab.busca.trim().toLowerCase();
  return (
    (!b || [c.nome, c.email, c.telefone].some((v) => (v || '').toLowerCase().includes(b))) &&
    passaFiltros(c, COLUNAS_COLAB, state.filtrosColab, ignorar)
  );
}

function colaboradoresFiltrados() {
  const lista = state.colaboradores.filter((c) => passaFiltroColab(c));
  const { campo, dir } = state.ordemColab;
  if (!campo) return lista;
  // Ordena pelo valor salvo (as linhas não pulam durante a edição); empate por nome.
  const valor = COLUNAS_COLAB[campo].valor;
  return lista.sort((a, b) => dir * comparar(valor(a), valor(b)) || a.nome.localeCompare(b.nome, 'pt-BR'));
}

// ---------- Filtro por coluna, estilo Excel ----------
// Cada coluna filtrável tem um botão ▾ no cabeçalho que abre um painel com ordenação (opcional), pesquisa e a lista
// de valores existentes (com "(Selecionar tudo)" e "(Vazias)"). Filtro = Set dos valores permitidos; sem filtro = todos.

const comparar = (a, b) => (a === '' ? (b === '' ? 0 : 1) : b === '' ? -1 : a.localeCompare(b, 'pt-BR', { numeric: true }));
const codigoDe = (lista, id) => porId(lista, id)?.codigo || '';

const COLUNAS_ESCALA = {
  nome: { rotulo: 'Nome', valor: (c) => c.nome },
  torre: { rotulo: 'Torre', valor: (c) => codigoDe(state.torres, c.torre_id) },
  turno: { rotulo: 'Turno', valor: (c) => codigoDe(state.turnos, c.turno_id) },
  // Multivalor: filtra por combinação exata de mesas (não por mesa individual).
  mesa: { rotulo: 'Mesa', valor: (c) => nomesMesas(c).join(', ') },
  contrato: { rotulo: 'Contrato', valor: (c) => codigoDe(state.contratos, c.contrato_id) },
  horario: { rotulo: 'Horário', valor: (c) => horarioDoTurno(porId(state.turnos, c.turno_id)) },
  horario_fds: { rotulo: 'Horário FDS', valor: (c) => textoFds(c) },
  escala: { rotulo: 'Escala', valor: (c) => (porId(state.turnos, c.turno_id)?.padrao || '').toUpperCase() },
  equipe: { rotulo: 'Equipe', valor: (c) => c.equipe || 'FIXO' },
};

const COLUNAS_COLAB = {
  nome: { rotulo: 'Nome', valor: (c) => c.nome },
  email: { rotulo: 'E-mail', valor: (c) => c.email || '' },
  telefone: { rotulo: 'Telefone', valor: (c) => c.telefone || '' },
  mes_inicio: { rotulo: 'Mês início', titulo: 'Mês de contratação; também é o início do sobreaviso quando esse campo está vazio', valor: (c) => c.mes_inicio || '' },
  mes_inicio_escala: {
    rotulo: 'Mês início na escala',
    titulo: 'A partir de qual mês aparece na escala',
    valor: (c) => c.mes_inicio_escala || '',
  },
  mes_fim: {
    rotulo: 'Mês fim',
    titulo: 'Último mês em que aparece na escala e no sobreaviso (mesmo desativado); vazio = enquanto ativo',
    valor: (c) => c.mes_fim || '',
  },
  torre: COLUNAS_ESCALA.torre,
  turno: COLUNAS_ESCALA.turno,
  turno_fds: {
    rotulo: 'Turno FDS',
    titulo: 'Turno de fim de semana',
    valor: (c) => (naoParticipaFds(c) ? 'Não participa' : codigoDe(state.turnos, c.turno_fds_id)),
  },
  mesa: COLUNAS_ESCALA.mesa,
  contrato: COLUNAS_ESCALA.contrato,
  sobreaviso: { rotulo: 'Sobreaviso', valor: (c) => codigoDe(state.torres, c.sobreaviso_torre_id) },
  sobreaviso_mes_inicio: {
    rotulo: 'Início sobreaviso',
    titulo: 'A partir de qual mês entra no sobreaviso (vazio = usa o Mês início)',
    valor: (c) => c.sobreaviso_mes_inicio || '',
  },
  sobreaviso_mes_fim: {
    rotulo: 'Fim sobreaviso',
    titulo: 'Último mês no sobreaviso (vazio = usa o Mês fim)',
    valor: (c) => c.sobreaviso_mes_fim || '',
  },
  ativo: { rotulo: 'Ativo', titulo: 'Acesso ao sistema', valor: (c) => (c.ativo ? 'Sim' : 'Não') },
  na_escala: { rotulo: 'Na escala', titulo: 'Aparece na escala', valor: (c) => (c.na_escala ? 'Sim' : 'Não') },
  equipe: { rotulo: 'Equipe', valor: (c) => c.equipe || 'FIXO' },
  alias: { rotulo: 'Alias', valor: (c) => c.alias || '' },
  // Só pra exportação: a coluna "Acesso" da tabela não é uma célula comum (tem botão/checkbox), então não
  // está na lista de colunas exibidas, mas a exportação deve trazer tudo que o admin vê na tela.
  admin: { rotulo: 'Admin', valor: (c) => (c.admin ? 'Sim' : 'Não') },
  senha: { rotulo: 'Senha', titulo: 'Ainda usa a senha padrão?', valor: (c) => (c.senha_padrao ? 'Padrão' : 'Própria') },
};

function passaFiltros(item, colunas, filtros, ignorar) {
  return Object.entries(filtros).every(([k, permitidos]) => k === ignorar || permitidos.has(colunas[k].valor(item)));
}

function botaoFiltro(chave, filtros, mesaKey) {
  return `<button class="filtro-btn ${filtros[chave] ? 'ativo' : ''}" data-filtro="${chave}" ${
    mesaKey !== undefined ? `data-mesa="${esc(mesaKey)}"` : ''
  } title="${filtros[chave] ? 'Filtrado — clique para alterar' : 'Filtrar'}">▾</button>`;
}

function thFiltroColab(chave) {
  const col = COLUNAS_COLAB[chave];
  const { campo, dir } = state.ordemColab;
  const seta = campo === chave ? (dir === 1 ? ' ▲' : ' ▼') : '';
  return `<th class="th-filtro" ${col.titulo ? `title="${col.titulo}"` : ''}>${col.rotulo}${seta} ${botaoFiltro(chave, state.filtrosColab)}</th>`;
}

let painelFiltro = null;
function fecharFiltro() {
  painelFiltro?.remove();
  painelFiltro = null;
}
document.addEventListener('mousedown', (e) => {
  if (painelFiltro && !painelFiltro.contains(e.target) && !e.target.closest('[data-filtro]')) fecharFiltro();
});

function abrirFiltro(ancora, { titulo, valores, selecionados, ordem = 0, aoOrdenar, aoAplicar }) {
  fecharFiltro();
  const contagem = new Map();
  for (const v of valores) contagem.set(v, (contagem.get(v) || 0) + 1);
  // Valores filtrados por outras colunas que já estavam marcados continuam na lista.
  for (const v of selecionados || []) if (!contagem.has(v)) contagem.set(v, 0);
  const distintos = [...contagem.keys()].sort(comparar);
  const marcados = new Set(selecionados ? distintos.filter((v) => selecionados.has(v)) : distintos);

  const p = document.createElement('div');
  p.className = 'filtro-painel';
  p.innerHTML = `
    ${
      aoOrdenar
        ? `<button class="ghost ${ordem === 1 ? 'ativo' : ''}" data-ord="1">↑ Classificar de A a Z</button>
           <button class="ghost ${ordem === -1 ? 'ativo' : ''}" data-ord="-1">↓ Classificar de Z a A</button><hr>`
        : ''
    }
    <button class="ghost" data-limpar ${selecionados ? '' : 'disabled'}>✕ Limpar filtro de "${esc(titulo)}"</button>
    <input type="search" placeholder="Pesquisar" data-busca>
    <div class="filtro-lista" data-lista></div>
    <div class="filtro-acoes"><button class="primary" data-ok>OK</button><button data-cancelar>Cancelar</button></div>`;
  document.body.append(p);
  painelFiltro = p;

  const lista = p.querySelector('[data-lista]');
  const busca = p.querySelector('[data-busca]');
  const ok = p.querySelector('[data-ok]');
  const rotulo = (v) => (v === '' ? '(Vazias)' : v);
  const visiveis = () => {
    const t = busca.value.trim().toLowerCase();
    return distintos.filter((v) => !t || rotulo(v).toLowerCase().includes(t));
  };
  const desenhar = () => {
    const vis = visiveis();
    const todos = vis.length > 0 && vis.every((v) => marcados.has(v));
    const algum = vis.some((v) => marcados.has(v));
    lista.innerHTML = vis.length
      ? `<label class="filtro-item filtro-tudo"><input type="checkbox" data-tudo ${todos ? 'checked' : ''}><span>(Selecionar tudo)</span></label>` +
        vis
          .map(
            (v) => `<label class="filtro-item"><input type="checkbox" data-i="${distintos.indexOf(v)}" ${marcados.has(v) ? 'checked' : ''}>
              <span class="${v === '' ? 'muted' : ''}">${esc(rotulo(v))}</span><small>${contagem.get(v)}</small></label>`
          )
          .join('')
      : '<div class="muted filtro-vazio">Nenhum resultado</div>';
    const tudo = lista.querySelector('[data-tudo]');
    if (tudo) tudo.indeterminate = algum && !todos;
    ok.disabled = !algum; // como no Excel: não dá para aplicar sem nenhum valor marcado
  };
  lista.onchange = (e) => {
    if (e.target.matches('[data-tudo]')) visiveis().forEach((v) => (e.target.checked ? marcados.add(v) : marcados.delete(v)));
    else {
      const v = distintos[Number(e.target.dataset.i)];
      if (e.target.checked) marcados.add(v);
      else marcados.delete(v);
    }
    desenhar();
  };
  busca.oninput = desenhar;
  busca.onkeydown = (e) => {
    if (e.key === 'Enter' && !ok.disabled) ok.click();
  };
  p.onclick = (e) => {
    if (e.target.closest('[data-cancelar]')) return fecharFiltro();
    if (e.target.closest('[data-limpar]')) {
      fecharFiltro();
      return aoAplicar(null);
    }
    const ord = e.target.closest('[data-ord]');
    if (ord) {
      fecharFiltro();
      return aoOrdenar(Number(ord.dataset.ord));
    }
    if (e.target.closest('[data-ok]')) {
      // Com pesquisa, vale só o que está visível e marcado (como no Excel).
      const escolhidos = new Set(busca.value.trim() ? visiveis().filter((v) => marcados.has(v)) : marcados);
      fecharFiltro();
      aoAplicar(escolhidos.size === distintos.length ? null : escolhidos);
    }
  };
  desenhar();

  // Posição: logo abaixo do botão, sem sair da janela.
  const r = ancora.getBoundingClientRect();
  const largura = p.offsetWidth || 260;
  const altura = p.offsetHeight || 360;
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - largura - 8))}px`;
  p.style.top = `${r.bottom + altura + 8 > innerHeight ? Math.max(8, r.top - altura - 4) : r.bottom + 4}px`;
  busca.focus();
}

// Popover para escolher várias Mesas (tags) de um colaborador — mesmo componente visual do filtro de
// coluna acima, mas as opções são as Mesas cadastradas e o resultado vai para quem chamou, não para um filtro.
function abrirSeletorMesas(ancora, { selecionados, aoAplicar }) {
  fecharFiltro();
  const marcados = new Set(selecionados || []);
  const p = document.createElement('div');
  p.className = 'filtro-painel';
  p.innerHTML = `
    <div class="filtro-lista" data-lista>${
      state.mesas.length
        ? state.mesas
            .map(
              (m) =>
                `<label class="filtro-item"><input type="checkbox" data-i="${m.id}" ${marcados.has(m.id) ? 'checked' : ''}>
                  <span>${esc(m.codigo)}</span></label>`
            )
            .join('')
        : '<div class="muted filtro-vazio">Nenhuma mesa cadastrada</div>'
    }</div>
    <div class="filtro-acoes"><button class="primary" data-ok>OK</button><button data-cancelar>Cancelar</button></div>`;
  // Dentro de um <dialog> (showModal), o top layer nativo fica sempre acima do body normal — anexar aqui
  // dentro em vez de document.body, senão o popover fica escondido atrás do próprio diálogo.
  (ancora.closest('dialog') || document.body).append(p);
  painelFiltro = p;
  p.querySelector('[data-lista]').onchange = (e) => {
    const id = Number(e.target.dataset.i);
    if (e.target.checked) marcados.add(id);
    else marcados.delete(id);
  };
  p.onclick = (e) => {
    if (e.target.closest('[data-cancelar]')) return fecharFiltro();
    if (e.target.closest('[data-ok]')) {
      fecharFiltro();
      aoAplicar([...marcados]);
    }
  };
  const r = ancora.getBoundingClientRect();
  const largura = p.offsetWidth || 220;
  const altura = p.offsetHeight || 240;
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - largura - 8))}px`;
  p.style.top = `${r.bottom + altura + 8 > innerHeight ? Math.max(8, r.top - altura - 4) : r.bottom + 4}px`;
}

// Popover de escolha única: clicar num item já aplica, sem OK/Cancelar. Mesmo shell visual/posicionamento
// do filtro/seletor de mesas acima; usado pela Escala Extraordinária (escolher turno, escolher colaborador).
// Popover de escolha única com busca por texto quando há itens suficientes pra valer a pena.
// detalhe(it), se passado, aparece como uma 2ª linha discreta embaixo do rótulo (ex.: torre/turno do
// colaborador), pra distinguir homônimos. Com busca, Enter escolhe o item quando só um resultado sobra.
function abrirSeletorUnico(ancora, { itens, rotulo, detalhe, vazio, aoEscolher, busca: comBusca = itens.length > 6 }) {
  fecharFiltro();
  const p = document.createElement('div');
  p.className = 'filtro-painel';
  const linhaItem = (it) =>
    `<button type="button" class="ghost" data-i="${itens.indexOf(it)}"><span>${esc(rotulo(it))}</span>${
      detalhe && detalhe(it) ? `<small class="muted">${esc(detalhe(it))}</small>` : ''
    }</button>`;
  const desenharLista = (termo) => {
    const t = termo.trim().toLowerCase();
    const visiveis = t ? itens.filter((it) => rotulo(it).toLowerCase().includes(t)) : itens;
    return visiveis.length ? visiveis.map(linhaItem).join('') : `<div class="muted filtro-vazio">${esc(vazio || 'Nenhum resultado')}</div>`;
  };
  p.innerHTML = `
    ${comBusca ? '<input type="search" placeholder="Pesquisar" data-busca>' : ''}
    <div class="filtro-lista" data-lista>${itens.length ? desenharLista('') : `<div class="muted filtro-vazio">${esc(vazio || 'Nada disponível')}</div>`}</div>`;
  (ancora.closest('dialog') || document.body).append(p);
  painelFiltro = p;
  const lista = p.querySelector('[data-lista]');
  const campoBusca = p.querySelector('[data-busca]');
  if (campoBusca) {
    campoBusca.oninput = () => (lista.innerHTML = desenharLista(campoBusca.value));
    // Enter escolhe direto quando a busca já deixou só um resultado — evita precisar clicar.
    campoBusca.onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      const botoes = lista.querySelectorAll('[data-i]');
      if (botoes.length === 1) botoes[0].click();
    };
  }
  p.onclick = (e) => {
    const b = e.target.closest('[data-i]');
    if (!b) return;
    const item = itens[Number(b.dataset.i)];
    fecharFiltro();
    aoEscolher(item);
  };
  const r = ancora.getBoundingClientRect();
  const largura = p.offsetWidth || 220;
  const altura = p.offsetHeight || 240;
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - largura - 8))}px`;
  p.style.top = `${r.bottom + altura + 8 > innerHeight ? Math.max(8, r.top - altura - 4) : r.bottom + 4}px`;
  if (campoBusca) campoBusca.focus();
}

// ----- Tabela de colaboradores: leitura por padrão; "Editar" libera a tabela inteira -----
// No modo edição as mudanças ficam em state.rascunho (id → campos alterados) até "Salvar alterações".

// Equipe: enum fixo (não é cadastro), mesmo padrão visual (tag colorida) dos outros campos de seleção.
const EQUIPES = [
  { id: 'FIXO', codigo: 'FIXO', nome: 'Fixo', cor: '#64748b', ativo: 1 },
  { id: 'A', codigo: 'A', nome: 'Equipe A', cor: '#2563eb', ativo: 1 },
  { id: 'B', codigo: 'B', nome: 'Equipe B', cor: '#16a34a', ativo: 1 },
];

const CAMPOS_SELECT = {
  torre_id: () => torresReais(),
  turno_id: () => state.turnos,
  turno_fds_id: () => state.turnos,
  sobreaviso_torre_id: () => state.torres,
  contrato_id: () => state.contratos,
  equipe: () => EQUIPES,
};

const normalizar = (v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? '1' : '0') : String(v).trim());

function valorAtual(c, campo) {
  const r = state.rascunho.get(c.id);
  return r && campo in r ? r[campo] : c[campo];
}

function alterado(c, campo) {
  return !!state.rascunho.get(c.id) && campo in state.rascunho.get(c.id);
}

function registrarRascunho(c, campo, valor) {
  const r = state.rascunho.get(c.id) || {};
  const original = campo === 'turno_fds_id' ? valorFds(c) : c[campo];
  if (normalizar(valor) === normalizar(original)) delete r[campo];
  else r[campo] = valor;
  if (Object.keys(r).length) state.rascunho.set(c.id, r);
  else state.rascunho.delete(c.id);
}

const totalAlteracoes = () => [...state.rascunho.values()].reduce((n, r) => n + Object.keys(r).length, 0);

function renderAcoesTabela() {
  const el = $('#acoes-tabela');
  if (!el) return;
  if (!state.editando) {
    el.innerHTML = `<button id="btn-exportar-colab" title="Baixa em Excel as linhas visíveis (com os filtros e a ordenação atuais)">⤓ Exportar Excel</button><button id="btn-editar">✎ Editar</button><button class="primary" id="novo">+ Novo colaborador</button>`;
    $('#btn-exportar-colab').onclick = exportarColaboradores;
    $('#btn-editar').onclick = () => {
      state.editando = true;
      renderAcoesTabela();
      renderColaboradores();
    };
    $('#novo').onclick = () => formColaborador();
    return;
  }
  const n = totalAlteracoes();
  el.innerHTML = `
    <span class="muted">${n ? `${n} alteraç${n > 1 ? 'ões' : 'ão'} não salva${n > 1 ? 's' : ''}` : 'Modo edição'}</span>
    <button id="btn-cancelar">Cancelar</button>
    <button class="primary" id="btn-salvar" ${n ? '' : 'disabled'}>Salvar alterações</button>`;
  $('#btn-cancelar').onclick = () => {
    if (totalAlteracoes() && !confirm('Descartar as alterações não salvas?')) return;
    sairDaEdicao();
  };
  $('#btn-salvar').onclick = salvarRascunho;
}

// Exporta para Excel os colaboradores visíveis na tabela (mesmos filtros e ordenação), com todas as colunas.
function exportarColaboradores() {
  const lista = colaboradoresFiltrados();
  if (!lista.length) return toast('Nenhum colaborador para exportar.', true);
  const chaves = Object.keys(COLUNAS_COLAB);
  const larguras = {
    nome: 38, email: 40, telefone: 18, mes_inicio: 14, mes_inicio_escala: 18, mes_fim: 14,
    sobreaviso_mes_inicio: 16, sobreaviso_mes_fim: 16,
  };
  const blob = criarXlsx({
    aba: 'Colaboradores',
    colunas: chaves.map((k) => ({ largura: larguras[k] || 13 })),
    linhas: [
      { altura: 22, celulas: chaves.map((k) => ({ v: COLUNAS_COLAB[k].rotulo.toUpperCase(), e: { ...XL.cabecalho, align: k === 'nome' ? 'left' : 'center' } })) },
      ...lista.map((c) => ({
        celulas: chaves.map((k) => ({ v: COLUNAS_COLAB[k].valor(c), e: k === 'nome' ? { bold: true, align: 'left' } : { align: 'left' } })),
      })),
    ],
    congelar: { linhas: 1, colunas: 1 },
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `colaboradores-${hojeStr()}.xlsx`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`${lista.length} colaborador(es) exportado(s).`);
}

function sairDaEdicao() {
  state.editando = false;
  state.rascunho.clear();
  renderAcoesTabela();
  renderColaboradores();
}

async function salvarRascunho() {
  const linhas = [...state.rascunho].map(([id, campos]) => ({ id, ...campos }));
  if (!linhas.length) return;
  const btn = $('#btn-salvar');
  btn.disabled = true;
  try {
    const r = await api('PUT', '/colaboradores/lote', { linhas });
    await carregarBase();
    sairDaEdicao();
    toast(`${r.alterados} colaborador(es) atualizado(s).`);
  } catch (err) {
    // Nada foi gravado: mantém o rascunho para corrigir.
    toast(err.message, true);
    btn.disabled = false;
  }
}

function celulaSelect(c, campo, lista, rotulo, vazio, travado = false) {
  const v = valorAtual(c, campo);
  const atual = v === '' || v === null || v === undefined ? null : Number(v);
  const item = porId(lista, atual);
  return `<td class="ed ${alterado(c, campo) ? 'alterado' : ''}"><select data-f="${campo}" class="tag-sel" ${
    travado ? 'disabled' : ''
  } style="--c:${esc(item?.cor || 'transparent')}">${opcoes(lista, atual, rotulo, vazio)}</select></td>`;
}

// Mesa é multivalor (tags): a célula vira um botão com os chips atuais, que abre o seletor de mesas.
function celulaMesas(c, travado) {
  const ids = valorAtual(c, 'mesa_ids') || [];
  const chips = ids.map((id) => tagMesa(porId(state.mesas, id))).join(' ') || '<span class="muted">—</span>';
  return `<td class="ed ${alterado(c, 'mesa_ids') ? 'alterado' : ''}"><button type="button" class="ghost" data-mesas="${
    c.id
  }" ${travado ? 'disabled' : ''}>${chips}</button></td>`;
}

// Equipe: select de enum fixo (FIXO/A/B), mesmo visual de celulaSelect mas sem id numérico.
function celulaEquipe(c, travado) {
  const atual = valorAtual(c, 'equipe') || 'FIXO';
  const item = EQUIPES.find((x) => x.id === atual);
  return `<td class="ed ${alterado(c, 'equipe') ? 'alterado' : ''}"><select data-f="equipe" class="tag-sel" ${
    travado ? 'disabled' : ''
  } style="--c:${esc(item?.cor || 'transparent')}">${opcoes(EQUIPES, atual, (x) => x.nome)}</select></td>`;
}

function celulaTexto(c, campo, classe, tipo, travado = false) {
  return `<td class="ed ${alterado(c, campo) ? 'alterado' : ''}"><input data-f="${campo}" class="${classe}" type="${tipo}" maxlength="120" value="${esc(
    valorAtual(c, campo)
  )}" placeholder="—" ${travado ? 'disabled' : ''}></td>`;
}

// Mesma linha nos dois modos; fora do modo edição os campos ficam travados (disabled).
// Coluna "Acesso" (visível só para admins): funciona nos dois modos, fora do rascunho de edição.
function celulaAcesso(c) {
  return `<td class="acesso nowrap"><div>
    <span class="${c.senha_padrao ? 'muted' : ''}" title="${c.senha_padrao ? 'Ainda usa a senha padrão' : 'Já trocou a senha'}">${
      c.senha_padrao ? 'Senha padrão' : 'Senha própria'
    }</span>
    <button class="ghost icon" data-reset="${c.id}" title="Voltar a senha de ${esc(c.nome)} para a padrão">🔑</button>
    <label class="interruptor" title="Administrador"><input type="checkbox" data-admin="${c.id}" ${c.admin ? 'checked' : ''}><span></span>Admin</label>
  </div></td>`;
}

// Turno de fim de semana na tabela (inclui "Não participa").
function celulaFds(c, travado) {
  const r = state.rascunho.get(c.id);
  const v = r && 'turno_fds_id' in r ? r.turno_fds_id : valorFds(c);
  const atual = v === 'NP' ? 'NP' : v === '' || v === null || v === undefined ? null : Number(v);
  const item = typeof atual === 'number' ? porId(state.turnos, atual) : null;
  return `<td class="ed ${alterado(c, 'turno_fds_id') ? 'alterado' : ''}"><select data-f="turno_fds_id" class="tag-sel" ${
    travado ? 'disabled' : ''
  } style="--c:${esc(item?.cor || 'transparent')}">${opcoesFds(atual, (t) => `${t.codigo} · ${t.inicio}–${t.fim}`, '—')}</select></td>`;
}

function linhaColaborador(c, torresSA, travado) {
  const ativo = normalizar(valorAtual(c, 'ativo')) === '1';
  return `
    ${celulaTexto(c, 'nome', 'w-nome', 'text', travado)}
    ${celulaTexto(c, 'email', 'w-email', 'email', travado)}
    ${celulaTexto(c, 'telefone', 'w-tel', 'tel', travado)}
    ${celulaTexto(c, 'alias', 'w-alias', 'text', travado)}
    ${celulaTexto(c, 'mes_inicio', 'w-mes-inicio', 'month', travado)}
    ${celulaTexto(c, 'mes_inicio_escala', 'w-mes-inicio', 'month', travado)}
    ${celulaTexto(c, 'mes_fim', 'w-mes-inicio', 'month', travado)}
    ${celulaSelect(c, 'torre_id', torresReais(), (t) => t.codigo, '—', travado)}
    ${celulaSelect(c, 'turno_id', state.turnos, (t) => `${t.codigo} · ${t.inicio}–${t.fim}`, '—', travado)}
    ${celulaFds(c, travado)}
    ${celulaMesas(c, travado)}
    ${celulaSelect(c, 'contrato_id', state.contratos, (x) => x.codigo, '—', travado)}
    ${celulaEquipe(c, travado)}
    ${celulaSelect(c, 'sobreaviso_torre_id', torresSA, (t) => t.codigo, '—', travado)}
    ${celulaTexto(c, 'sobreaviso_mes_inicio', 'w-mes-inicio', 'month', travado)}
    ${celulaTexto(c, 'sobreaviso_mes_fim', 'w-mes-inicio', 'month', travado)}
    <td class="ed center ${alterado(c, 'ativo') ? 'alterado' : ''}"><input type="checkbox" data-f="ativo" ${ativo ? 'checked' : ''} ${
      travado ? 'disabled' : ''
    }></td>
    <td class="ed center ${alterado(c, 'na_escala') ? 'alterado' : ''}"><input type="checkbox" data-f="na_escala" ${
      normalizar(valorAtual(c, 'na_escala')) === '1' ? 'checked' : ''
    } ${travado ? 'disabled' : ''} title="Aparece na escala"></td>
    ${state.usuario?.admin ? celulaAcesso(c) : ''}
    <td class="actions">${travado ? `<button class="ghost danger icon" data-del="${c.id}" title="Excluir">✕</button>` : ''}</td>`;
}

function renderColaboradores() {
  const lista = colaboradoresFiltrados();
  const limpar = $('#limpar-filtros-colab');
  if (limpar) limpar.hidden = !Object.keys(state.filtrosColab).length && !state.ordemColab.campo;
  const sel = state.selecionados;
  // Remove da seleção quem não existe mais (ex.: excluído).
  for (const id of sel) if (!porId(state.colaboradores, id)) sel.delete(id);
  renderBarraLote();

  const el = $('#lista');
  if (!lista.length) {
    el.innerHTML = `<div class="empty">${state.colaboradores.length ? 'Nenhum colaborador encontrado.' : 'Nenhum colaborador cadastrado ainda.'}</div>`;
    return;
  }
  const editando = state.editando;
  const torresSA = state.torres.filter((t) => t.permite_sobreaviso);
  const marcadosVisiveis = lista.filter((c) => sel.has(c.id)).length;
  el.innerHTML = `<table class="list colab editavel ${editando ? '' : 'travada'}"><thead><tr>
      <th class="sel"><input type="checkbox" id="sel-todos" title="Selecionar todos os exibidos" ${
        marcadosVisiveis === lista.length ? 'checked' : ''
      }></th>
      ${['nome', 'email', 'telefone', 'alias', 'mes_inicio', 'mes_inicio_escala', 'mes_fim', 'torre', 'turno', 'turno_fds', 'mesa', 'contrato', 'equipe', 'sobreaviso', 'sobreaviso_mes_inicio', 'sobreaviso_mes_fim', 'ativo', 'na_escala']
        .map(thFiltroColab)
        .join('')}${state.usuario?.admin ? '<th>Acesso</th>' : ''}<th></th>
    </tr></thead><tbody>${lista
      .map((c) => {
        const inativo = normalizar(valorAtual(c, 'ativo')) !== '1';
        return `<tr class="${inativo ? 'inativo' : ''} ${sel.has(c.id) ? 'selecionado' : ''}" data-id="${c.id}">
          <td class="sel"><input type="checkbox" data-sel="${c.id}" ${sel.has(c.id) ? 'checked' : ''}></td>
          ${linhaColaborador(c, torresSA, !editando)}</tr>`;
      })
      .join('')}</tbody></table>`;


  const todos = $('#sel-todos');
  todos.indeterminate = marcadosVisiveis > 0 && marcadosVisiveis < lista.length;
  todos.onchange = () => {
    lista.forEach((c) => (todos.checked ? sel.add(c.id) : sel.delete(c.id)));
    renderColaboradores();
  };

  // Edição: registra no rascunho e destaca a célula, sem ir ao servidor.
  const registrar = (inp) => {
    const c = porId(state.colaboradores, Number(inp.closest('tr').dataset.id));
    const campo = inp.dataset.f;
    registrarRascunho(c, campo, inp.type === 'checkbox' ? inp.checked : inp.value);
    inp.closest('td').classList.toggle('alterado', alterado(c, campo));
    if (inp.tagName === 'SELECT') {
      const lista = CAMPOS_SELECT[campo]();
      // Ids numéricos (torre_id…) e ids-texto (equipe) convivem aqui: tenta os dois formatos.
      const item = porId(lista, inp.value) || porId(lista, Number(inp.value));
      inp.style.setProperty('--c', item?.cor || 'transparent');
    }
    if (campo === 'ativo') inp.closest('tr').classList.toggle('inativo', !inp.checked);
    renderAcoesTabela();
  };
  el.onchange = async (e) => {
    const adm = e.target.closest('[data-admin]');
    if (adm) {
      const c = porId(state.colaboradores, Number(adm.dataset.admin));
      adm.disabled = true;
      try {
        await api('PUT', `/colaboradores/${c.id}/admin`, { admin: adm.checked });
        toast(`${c.nome} ${adm.checked ? 'agora é administrador' : 'deixou de ser administrador'}.`);
        if (c.id === state.usuario.id && !adm.checked) {
          state.usuario.admin = false;
          renderUsuario();
          location.hash = '#escala';
          return;
        }
      } catch (err) {
        toast(err.message, true);
      }
      await carregarBase();
      return renderColaboradores();
    }
    const inp = e.target.closest('[data-f]');
    if (inp) registrar(inp);
  };
  el.oninput = (e) => {
    const inp = e.target.closest('input[data-f]:not([type=checkbox])');
    if (inp) registrar(inp);
  };

  el.onkeydown = (e) => {
    const inp = e.target.closest('input[data-f]:not([type=checkbox])');
    if (!inp) return;
    if (e.key === 'Escape') {
      // Volta ao valor salvo.
      const c = porId(state.colaboradores, Number(inp.closest('tr').dataset.id));
      inp.value = c[inp.dataset.f] ?? '';
      registrar(inp);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const tr = inp.closest('tr');
      const alvo = (e.shiftKey ? tr.previousElementSibling : tr.nextElementSibling)?.querySelector(`[data-f="${inp.dataset.f}"]`);
      if (alvo) alvo.focus(), alvo.select();
    }
  };

  el.onclick = async (e) => {
    const bf = e.target.closest('[data-filtro]');
    if (bf) {
      const chave = bf.dataset.filtro;
      const col = COLUNAS_COLAB[chave];
      return abrirFiltro(bf, {
        titulo: col.rotulo,
        valores: state.colaboradores.filter((c) => passaFiltroColab(c, chave)).map(col.valor),
        selecionados: state.filtrosColab[chave],
        ordem: state.ordemColab.campo === chave ? state.ordemColab.dir : 0,
        aoOrdenar(dir) {
          state.ordemColab = { campo: chave, dir };
          renderColaboradores();
        },
        aoAplicar(sel) {
          if (sel) state.filtrosColab[chave] = sel;
          else delete state.filtrosColab[chave];
          renderColaboradores();
        },
      });
    }
    const btnMesas = e.target.closest('[data-mesas]');
    if (btnMesas) {
      const c = porId(state.colaboradores, Number(btnMesas.dataset.mesas));
      return abrirSeletorMesas(btnMesas, {
        selecionados: valorAtual(c, 'mesa_ids') || [],
        aoAplicar(ids) {
          registrarRascunho(c, 'mesa_ids', ids);
          renderAcoesTabela();
          renderColaboradores();
        },
      });
    }
    const chk = e.target.closest('[data-sel]');
    if (chk) {
      const id = Number(chk.dataset.sel);
      // Shift + clique marca/desmarca o intervalo desde o último clicado.
      const ids = lista.map((c) => c.id);
      if (e.shiftKey && ids.includes(state.ultimoSelecionado)) {
        const [a, b] = [ids.indexOf(state.ultimoSelecionado), ids.indexOf(id)].sort((x, y) => x - y);
        ids.slice(a, b + 1).forEach((x) => (chk.checked ? sel.add(x) : sel.delete(x)));
      } else if (chk.checked) sel.add(id);
      else sel.delete(id);
      state.ultimoSelecionado = id;
      return renderColaboradores();
    }
    const reset = e.target.closest('[data-reset]');
    if (reset) {
      const c = porId(state.colaboradores, Number(reset.dataset.reset));
      if (!confirm(`Voltar a senha de ${c.nome} para a senha padrão?`)) return;
      try {
        await api('POST', `/colaboradores/${c.id}/resetar-senha`);
        toast(`Senha de ${c.nome} voltou para a padrão.`);
        await carregarBase();
        renderColaboradores();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      const c = porId(state.colaboradores, Number(del.dataset.del));
      if (!confirm(`Excluir ${c.nome}? A escala e os sobreavisos dele também serão apagados.`)) return;
      try {
        await api('DELETE', `/colaboradores/${c.id}`);
        await carregarBase();
        renderColaboradores();
        toast('Colaborador excluído.');
      } catch (err) {
        toast(err.message, true);
      }
    }
  };
}

function renderBarraLote() {
  const el = $('#lote');
  const n = state.selecionados.size;
  el.hidden = !n;
  if (!n) return;
  el.innerHTML = `
    <strong>${n} selecionado${n > 1 ? 's' : ''}</strong>
    <button class="primary" data-a="editar">Editar em massa</button>
    <button class="danger" data-a="excluir">Excluir</button>
    <button class="ghost" data-a="limpar">Limpar seleção</button>`;
  el.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'limpar') {
      state.selecionados.clear();
      renderColaboradores();
    } else if (a === 'editar') {
      formLote();
    } else if (a === 'excluir') {
      if (!confirm(`Excluir ${n} colaborador(es)? A escala e os sobreavisos deles também serão apagados.`)) return;
      try {
        await api('POST', '/colaboradores/lote/excluir', { ids: [...state.selecionados] });
        state.selecionados.clear();
        await carregarBase();
        renderColaboradores();
        toast(`${n} colaborador(es) excluído(s).`);
      } catch (err) {
        toast(err.message, true);
      }
    }
  };
}

// Cada campo começa em "manter": só o que for alterado é enviado.
function formLote() {
  const ids = [...state.selecionados];
  const nomes = ids.map((id) => porId(state.colaboradores, id)?.nome).filter(Boolean);
  let mesaIdsLote; // undefined = manter como está; array = substituir pelo conjunto (vazio inclusive)
  const manter = '<option value="__manter" selected>— manter como está —</option>';
  const sel = (nome, lista, rotulo, vazio) =>
    `<select name="${nome}">${manter}${vazio ? `<option value="">${esc(vazio)}</option>` : ''}${lista
      .filter((x) => x.ativo)
      .map((x) => `<option value="${x.id}">${esc(rotulo(x))}</option>`)
      .join('')}</select>`;
  abrirDialog({
    titulo: `Editar ${ids.length} colaborador${ids.length > 1 ? 'es' : ''}`,
    confirmar: 'Aplicar',
    corpo: `
      <p class="hint">${esc(nomes.slice(0, 6).join(', '))}${nomes.length > 6 ? ` e mais ${nomes.length - 6}` : ''}.
        Só os campos alterados serão aplicados.</p>
      <div class="row">
        <label class="field"><span>Torre</span>${sel('torre_id', torresReais(), (t) => `${t.codigo} — ${t.nome}`)}</label>
        <label class="field"><span>Turno</span>${sel('turno_id', state.turnos, (t) => `${t.codigo} — ${t.inicio} às ${t.fim}`)}</label>
        <label class="field"><span>Turno de fim de semana</span><select name="turno_fds_id">${manter}${opcoesFds(
          '__nenhum',
          (t) => `${t.codigo} — ${t.inicio} às ${t.fim}`,
          'Sem turno de fim de semana'
        )}</select></label>
      </div>
      <div class="row">
        <label class="field"><span>Mesas</span>
          <div class="tags-campo"><span data-chips-mesas-lote class="muted">— manter como está —</span>
            <button type="button" class="ghost" data-abrir-mesas-lote>Substituir…</button></div>
        </label>
        <label class="field"><span>Contrato</span>${sel('contrato_id', state.contratos, (x) => `${x.codigo} — ${x.nome}`, 'Sem contrato')}</label>
        <label class="field"><span>Equipe</span>${sel('equipe', EQUIPES, (x) => x.nome)}</label>
      </div>
      <div class="row">
        <label class="field"><span>Sobreaviso</span>${sel(
          'sobreaviso_torre_id',
          state.torres.filter((t) => t.permite_sobreaviso),
          (t) => `${t.codigo} — ${t.nome}`,
          'Nenhum'
        )}</label>
      </div>
      <div class="row">
        <label class="field"><span>Status (acesso)</span><select name="ativo">${manter}<option value="1">Ativo</option><option value="0">Inativo</option></select></label>
        <label class="field"><span>Na escala</span><select name="na_escala">${manter}<option value="1">Aparece</option><option value="0">Não aparece</option></select></label>
      </div>`,
    async onSubmit(form) {
      const campos = {};
      for (const k of ['torre_id', 'turno_id', 'turno_fds_id', 'contrato_id', 'sobreaviso_torre_id', 'equipe']) {
        if (valor(form, k) !== '__manter') campos[k] = valor(form, k);
      }
      if (mesaIdsLote !== undefined) campos.mesa_ids = mesaIdsLote;
      if (valor(form, 'ativo') !== '__manter') campos.ativo = valor(form, 'ativo') === '1';
      if (valor(form, 'na_escala') !== '__manter') campos.na_escala = valor(form, 'na_escala') === '1';
      if (!Object.keys(campos).length) throw new Error('Altere ao menos um campo.');
      if (state.editando) {
        // No modo edição o lote entra no rascunho e é salvo junto com o resto.
        for (const id of ids) {
          const c = porId(state.colaboradores, id);
          if (c) Object.entries(campos).forEach(([k, v]) => registrarRascunho(c, k, v));
        }
        renderAcoesTabela();
        renderColaboradores();
        return;
      }
      const r = await api('PUT', '/colaboradores/lote', { ids, campos });
      await carregarBase();
      renderColaboradores();
      toast(`${r.alterados} colaborador(es) atualizado(s).`);
    },
    aoAbrir(form) {
      form.querySelector('[data-abrir-mesas-lote]').onclick = (e) => {
        abrirSeletorMesas(e.currentTarget, {
          selecionados: mesaIdsLote || [],
          aoAplicar(idsEscolhidos) {
            mesaIdsLote = idsEscolhidos;
            const alvo = form.querySelector('[data-chips-mesas-lote]');
            alvo.className = '';
            alvo.innerHTML = idsEscolhidos.length ? tagsMesas({ mesa_ids: idsEscolhidos }) : '<span class="muted">Nenhuma mesa</span>';
          },
        });
      };
    },
  });
}

function formColaborador(c = null) {
  const torresSA = state.torres.filter((t) => t.permite_sobreaviso);
  let mesaIds = c?.mesa_ids || [];
  abrirDialog({
    titulo: c ? 'Editar colaborador' : 'Novo colaborador',
    corpo: `
      <label class="field"><span>Nome *</span><input name="nome" required maxlength="120" value="${esc(c?.nome)}"></label>
      <div class="row">
        <label class="field"><span>E-mail</span><input name="email" type="email" maxlength="120" value="${esc(c?.email)}"></label>
        <label class="field"><span>Telefone</span><input name="telefone" type="tel" maxlength="30" placeholder="(11) 99999-9999" value="${esc(c?.telefone)}"></label>
        <label class="field"><span>Alias</span><input name="alias" maxlength="30" value="${esc(c?.alias)}"></label>
      </div>
      <div class="row">
        <label class="field"><span>Mês início</span><input name="mes_inicio" type="month" value="${esc(c?.mes_inicio)}" title="Mês de contratação; também é o início do sobreaviso quando o campo abaixo está vazio"></label>
        <label class="field"><span>Mês início na escala</span><input name="mes_inicio_escala" type="month" value="${esc(
          c?.mes_inicio_escala
        )}" title="A partir de qual mês aparece na escala; vazio = sem restrição"></label>
      </div>
      <div class="row">
        <label class="field"><span>Mês fim</span><input name="mes_fim" type="month" value="${esc(
          c?.mes_fim
        )}" title="Último mês em que aparece na escala e no sobreaviso, mesmo desativado; vazio = enquanto estiver ativo"></label>
      </div>
      <div class="row">
        <label class="field"><span>Torre *</span><select name="torre_id" required>${opcoes(
          torresReais(),
          c?.torre_id,
          (t) => `${t.codigo} — ${t.nome}`,
          'Selecione…'
        )}</select></label>
        <label class="field"><span>Turno *</span><select name="turno_id" required>${opcoes(
          state.turnos,
          c?.turno_id,
          (t) => `${t.codigo} — ${t.inicio} às ${t.fim}`,
          'Selecione…'
        )}</select></label>
        <label class="field"><span>Turno de fim de semana</span><select name="turno_fds_id">${opcoesFds(
          c ? valorFds(c) : null,
          (t) => `${t.codigo} — ${t.inicio} às ${t.fim}`,
          'Sem turno de fim de semana'
        )}</select></label>
      </div>
      <div class="row">
        <label class="field"><span>Mesas</span>
          <div class="tags-campo"><span data-chips-mesas>${tagsMesas({ mesa_ids: mesaIds })}</span>
            <button type="button" class="ghost" data-abrir-mesas>Escolher…</button></div>
        </label>
        <label class="field"><span>Contrato</span><select name="contrato_id">${opcoes(
          state.contratos,
          c?.contrato_id,
          (x) => `${x.codigo} — ${x.nome}`,
          'Sem contrato'
        )}</select></label>
        <label class="field"><span>Equipe</span><select name="equipe">${opcoes(EQUIPES, c?.equipe || 'FIXO', (x) => x.nome)}</select></label>
      </div>
      <div class="row">
        <label class="field"><span>Sobreaviso</span><select name="sobreaviso_torre_id">${opcoes(
          torresSA,
          c?.sobreaviso_torre_id,
          (t) => `${t.codigo} — ${t.nome}`,
          'Nenhum'
        )}</select></label>
        <label class="field"><span>Início sobreaviso</span><input name="sobreaviso_mes_inicio" type="month" value="${esc(
          c?.sobreaviso_mes_inicio
        )}" title="A partir de qual mês entra no sobreaviso; vazio = usa o Mês início"></label>
        <label class="field"><span>Fim sobreaviso</span><input name="sobreaviso_mes_fim" type="month" value="${esc(
          c?.sobreaviso_mes_fim
        )}" title="Último mês no sobreaviso; vazio = usa o Mês fim"></label>
      </div>
      <label class="check"><input type="checkbox" name="ativo" ${!c || c.ativo ? 'checked' : ''}> Ativo (acesso ao sistema)</label>
      <label class="check"><input type="checkbox" name="na_escala" ${!c || c.na_escala ? 'checked' : ''}> Aparece na escala</label>`,
    async onSubmit(form) {
      const body = {
        nome: valor(form, 'nome'),
        email: valor(form, 'email'),
        telefone: valor(form, 'telefone'),
        alias: valor(form, 'alias'),
        mes_inicio: valor(form, 'mes_inicio'),
        mes_inicio_escala: valor(form, 'mes_inicio_escala'),
        mes_fim: valor(form, 'mes_fim'),
        sobreaviso_mes_inicio: valor(form, 'sobreaviso_mes_inicio'),
        sobreaviso_mes_fim: valor(form, 'sobreaviso_mes_fim'),
        torre_id: valor(form, 'torre_id'),
        turno_id: valor(form, 'turno_id'),
        turno_fds_id: valor(form, 'turno_fds_id'),
        sobreaviso_torre_id: valor(form, 'sobreaviso_torre_id'),
        mesa_ids: mesaIds,
        contrato_id: valor(form, 'contrato_id'),
        equipe: valor(form, 'equipe'),
        ativo: marcado(form, 'ativo'),
        na_escala: marcado(form, 'na_escala'),
      };
      await api(c ? 'PUT' : 'POST', c ? `/colaboradores/${c.id}` : '/colaboradores', body);
      await carregarBase();
      renderColaboradores();
      toast(c ? 'Colaborador atualizado.' : 'Colaborador cadastrado.');
    },
    aoAbrir(form) {
      form.querySelector('[data-abrir-mesas]').onclick = (e) => {
        abrirSeletorMesas(e.currentTarget, {
          selecionados: mesaIds,
          aoAplicar(ids) {
            mesaIds = ids;
            form.querySelector('[data-chips-mesas]').innerHTML = tagsMesas({ mesa_ids: mesaIds });
          },
        });
      };
    },
  });
}

// =====================================================================
// BANCO DE HORAS
// =====================================================================
// Separado por mês: o admin digita o saldo inicial de cada colaborador no início do mês; o saldo final é
// saldo inicial + lançamentos do mês (horas > 0 = crédito, < 0 = débito, ex.: folga agendada). A cada 8h de
// saldo final equivalem a 1 dia de folga. Tela e API são só para admins (dados sensíveis).

const HORAS_POR_DIA_BH = 8; // 1 dia de folga, para o botão "Agendar folga"

// Colunas filtráveis da tabela do Banco de Horas (nome já tem busca por texto).
const COLUNAS_BH = {
  torre: COLUNAS_ESCALA.torre,
  turno: COLUNAS_ESCALA.turno,
};

function passaFiltroBH(c, ignorar) {
  return passaFiltros(c, COLUNAS_BH, state.filtrosBH, ignorar);
}

function thFiltroBH(chave) {
  const col = COLUNAS_BH[chave];
  return `<th class="th-filtro">${col.rotulo} ${botaoFiltro(chave, state.filtrosBH)}</th>`;
}

async function carregarBancoHoras() {
  [state.bancoHoras, state.bhSaldos] = await Promise.all([api('GET', '/banco-horas'), api('GET', '/banco-horas/saldos')]);
}

function viewBancoHoras() {
  const f = state.filtroBH;
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Banco de Horas</h1><p>Saldo do mês vigente: saldo inicial menos os descontos (folgas e lançamentos) do mês. O saldo inicial é cadastrado em Lançar horas / Ver lançamentos; a cada 8h equivalem a 1 dia de folga.</p></div>
    </div>
    <div class="toolbar">
      <input id="busca-bh" type="search" placeholder="Buscar colaborador…" value="${esc(f.busca)}">
    </div>
    <div class="card list-wrap" id="lista-bh"><div class="empty">Carregando…</div></div>`;
  $('#busca-bh').oninput = (e) => {
    f.busca = e.target.value;
    renderBancoHoras();
  };
  carregarBancoHoras().then(renderBancoHoras).catch((e) => toast(e.message, true));
}

// Lançamentos do colaborador no mês (data YYYY-MM-DD começa com YYYY-MM).
const lancamentosDe = (colaboradorId, mes) =>
  (state.bancoHoras || []).filter((l) => l.colaborador_id === colaboradorId && l.data.startsWith(mes));
// Saldo inicial digitado para o mês (null = ainda não cadastrado).
const saldoInicialBH = (colaboradorId, mes) =>
  (state.bhSaldos || []).find((s) => s.colaborador_id === colaboradorId && s.mes === mes)?.saldo_inicial ?? null;
const movimentoBH = (colaboradorId, mes) => lancamentosDe(colaboradorId, mes).reduce((n, l) => n + l.horas, 0);
const saldoBH = (colaboradorId, mes) => (saldoInicialBH(colaboradorId, mes) ?? 0) + movimentoBH(colaboradorId, mes);
const fmtHorasSinal = (h) => (h > 0 ? `+${fmtHoras(h)}` : fmtHoras(h));

// "2 dias de folga", "1 dia e 4h de folga", "3h em débito" ou "Sem lançamentos".
function equivalenteBH(total) {
  if (!total) return 'Sem lançamentos';
  const abs = Math.abs(total);
  const dias = Math.floor(abs / HORAS_POR_DIA_BH);
  const resto = Math.round((abs - dias * HORAS_POR_DIA_BH) * 2) / 2;
  const partes = [];
  if (dias) partes.push(`${dias} dia${dias > 1 ? 's' : ''}`);
  if (resto) partes.push(fmtHoras(resto));
  return `${partes.join(' e ')} ${total > 0 ? 'de folga' : 'em débito'}`;
}

// Dias completos de folga a partir do saldo em horas (a cada 8h = 1 dia; a hora restante fica só no Saldo).
const diasBH = (total) => Math.trunc(total / HORAS_POR_DIA_BH);
const PAGINAS_ACAO_BH = ['Agendar folga', 'Lançar horas'];
const fmtDiasBH = (n) => (n ? `${n} dia${Math.abs(n) > 1 ? 's' : ''}` : '—');
const classeBH = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'muted');

function renderBancoHoras() {
  const el = $('#lista-bh');
  if (!el) return;
  const mes = mesAtual(); // a tabela mostra só o banco do mês vigente
  const busca = state.filtroBH.busca.trim().toLowerCase();
  // Maior saldo final primeiro; empate por nome.
  const saldos = new Map(state.colaboradores.map((c) => [c.id, saldoBH(c.id, mes)]));
  const lista = state.colaboradores
    .filter((c) => (!busca || c.nome.toLowerCase().includes(busca)) && passaFiltroBH(c))
    .sort((a, b) => saldos.get(b.id) - saldos.get(a.id) || a.nome.localeCompare(b.nome, 'pt-BR'));
  if (!lista.length) {
    el.innerHTML = `<div class="empty">${state.colaboradores.length ? 'Nenhum colaborador encontrado.' : 'Nenhum colaborador cadastrado ainda.'}</div>`;
    return;
  }
  const classe = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : 'muted');
  el.innerHTML = `<table class="list bh-tabela"><thead><tr>
      <th>Nome</th>${thFiltroBH('torre')}${thFiltroBH('turno')}<th title="Saldo inicial do mês vigente + lançamentos e folgas do mês">Saldo Atual</th><th title="A cada 8h de saldo, 1 dia de folga">Dias</th><th></th>
    </tr></thead><tbody>${lista
      .map((c) => {
        const total = saldos.get(c.id);
        const dias = diasBH(total);
        const n = lancamentosDe(c.id, mes).length;
        return `<tr class="${c.ativo ? '' : 'inativo'}" data-id="${c.id}">
          <td>${esc(c.nome)}</td>
          <td>${tagTorre(porId(state.torres, c.torre_id))}</td>
          <td>${tagTurno(porId(state.turnos, c.turno_id))}</td>
          <td class="bh-saldo-cel ${classe(total)}">${fmtHoras(total)}</td>
          <td class="bh-dias-cel ${classe(dias)}">${dias}</td>
          <td class="actions"><button class="ghost" data-bh-abrir="${c.id}">${n ? 'Ver lançamentos' : 'Lançar horas'}</button></td>
        </tr>`;
      })
      .join('')}</tbody></table>`;
  el.onclick = (e) => {
    const bf = e.target.closest('[data-filtro]');
    if (bf) {
      const chave = bf.dataset.filtro;
      const col = COLUNAS_BH[chave];
      return abrirFiltro(bf, {
        titulo: col.rotulo,
        valores: state.colaboradores.filter((c) => passaFiltroBH(c, chave)).map(col.valor),
        selecionados: state.filtrosBH[chave],
        aoAplicar(sel) {
          if (sel) state.filtrosBH[chave] = sel;
          else delete state.filtrosBH[chave];
          renderBancoHoras();
        },
      });
    }
    const b = e.target.closest('[data-bh-abrir]');
    if (b) dialogBancoHoras(porId(state.colaboradores, Number(b.dataset.bhAbrir)));
  };
}

// Dialog com o histórico de lançamentos do colaborador e um mini-formulário para lançar um novo, sem fechar
// (cada botão cuida do próprio envio, em vez do fluxo padrão de abrirDialog).
function dialogBancoHoras(c) {
  dialog.classList.add('larga');
  dialog.addEventListener('close', () => dialog.classList.remove('larga'), { once: true });
  dialogForm.onsubmit = (e) => e.preventDefault();
  let editandoMes = null; // mês cujo saldo inicial está sendo editado na tabela "Saldos por mês"
  let paginaAcao = 0; // carrossel de ações: 0 = Agendar folga (primeira página), 1 = Lançar horas
  const mesesAdicionados = new Set(); // meses incluídos pelo "Adicionar mês" que ainda não têm saldo salvo
  const render = () => {
    // Histórico com todos os lançamentos, mais recente primeiro (id crescente = ordem de lançamento).
    // Saldo do topo = mês vigente (saldo inicial + lançamentos do mês).
    const mes = mesAtual();
    const lista = (state.bancoHoras || [])
      .filter((l) => l.colaborador_id === c.id)
      .sort((a, b) => b.data.localeCompare(a.data) || b.id - a.id);
    const inicial = saldoInicialBH(c.id, mes);
    const total = saldoBH(c.id, mes);
    // Meses com saldo inicial ou lançamentos do colaborador, mais o mês aberto na tela; mais recente primeiro.
    const meses = [
      ...new Set([
        mes,
        ...mesesAdicionados,
        ...(state.bhSaldos || []).filter((s) => s.colaborador_id === c.id).map((s) => s.mes),
        ...(state.bancoHoras || []).filter((l) => l.colaborador_id === c.id).map((l) => l.data.slice(0, 7)),
      ]),
    ].sort((a, b) => b.localeCompare(a));
    const linhaMes = (ms) => {
      const ini = saldoInicialBH(c.id, ms);
      const fim = saldoBH(c.id, ms);
      const nome = rotuloMes(ms).replace(/^./, (l) => l.toUpperCase());
      const celInicial =
        editandoMes === ms
          ? `<input type="text" inputmode="decimal" class="bh-inicial-input" data-bh-inicial value="${
              ini === null ? '' : String(ini).replace('.', ',')
            }" placeholder="horas" aria-label="Saldo inicial de ${esc(nome)}">`
          : ini === null
            ? '<span class="muted">—</span>'
            : fmtHoras(ini);
      const acoes =
        editandoMes === ms
          ? '<button type="button" class="primary" data-bh-inicial-salvar>Salvar</button> <button type="button" class="ghost" data-bh-inicial-cancelar>Cancelar</button>'
          : `<button type="button" class="ghost" data-bh-inicial-editar="${ms}">Editar</button>${
              ms === mes ? '' : ` <button type="button" class="ghost danger icon" data-bh-mes-remover="${ms}" title="Remover mês">✕</button>`
            }`;
      const dias = diasBH(fim);
      return `<tr${ms === mes ? ' class="bh-mes-atual"' : ''}><td>${esc(nome)}${
        ms === mes ? ' <span class="bh-chip">atual</span>' : ''
      }</td><td class="bh-num">${celInicial}</td><td class="bh-num ${classeBH(fim)}">${fmtHoras(fim)}</td><td class="bh-num ${classeBH(
        dias
      )}">${fmtDiasBH(dias)}</td><td class="actions">${acoes}</td></tr>`;
    };
    const diasAtual = diasBH(total);
    dialogForm.innerHTML = `
      <header class="bh-head">
        <h2>${esc(c.nome)}</h2>
        <p class="muted">Banco de horas · ${esc(rotuloMes(mes))}</p>
      </header>
      <div class="body">
        <div class="bh-resumo">
          <div class="bh-kpi"><span>Saldo inicial</span><strong>${inicial === null ? '—' : fmtHoras(inicial)}</strong><small>cadastrado no mês</small></div>
          <div class="bh-kpi bh-kpi-destaque"><span>Saldo atual</span><strong class="${classeBH(total)}">${fmtHoras(
            total
          )}</strong><small>${esc(equivalenteBH(total))}</small></div>
          <div class="bh-kpi"><span>Dias a compensar</span><strong class="${classeBH(diasAtual)}">${diasAtual}</strong><small>1 dia a cada ${fmtHoras(
            HORAS_POR_DIA_BH
          )}</small></div>
        </div>

        <section>
          <div class="bh-rotulo-linha">
            <span class="bh-rotulo">Saldos por mês</span>
            <div class="bh-add-mes">
              <input type="month" data-bh-novo-mes value="${somarMes(meses[0], 1)}" aria-label="Mês a adicionar">
              <button type="button" data-bh-add-mes>+ Adicionar mês</button>
            </div>
          </div>
          <div class="bh-tabela-wrap">
            <table class="list bh-historico"><thead><tr><th>Mês</th><th class="bh-num">Saldo inicial</th><th class="bh-num" title="Saldo inicial + lançamentos e folgas do mês">Saldo</th><th class="bh-num" title="1 dia a cada ${fmtHoras(
              HORAS_POR_DIA_BH
            )} de saldo">Dias a compensar</th><th></th></tr></thead>
              <tbody>${meses.map(linhaMes).join('')}</tbody></table>
          </div>
        </section>

        <div class="bh-carrossel">
          <div class="bh-carrossel-nav">
            <button type="button" class="ghost icon" data-bh-pag="-1" title="Anterior" aria-label="Anterior">‹</button>
            <div class="bh-carrossel-abas" role="tablist">
              ${PAGINAS_ACAO_BH.map(
                (t, i) =>
                  `<button type="button" role="tab" class="bh-aba${i === paginaAcao ? ' ativa' : ''}" aria-selected="${i === paginaAcao}" data-bh-aba="${i}">${t}</button>`
              ).join('')}
            </div>
            <button type="button" class="ghost icon" data-bh-pag="1" title="Próximo" aria-label="Próximo">›</button>
          </div>
          <section class="bh-acao" ${paginaAcao === 0 ? '' : 'hidden'}>
            <label class="field"><span>Tipo de desconto</span><select data-bh-folga-modo>
              <option value="DIA">Dia completo (${fmtHoras(HORAS_POR_DIA_BH)})</option>
              <option value="DIA12">Dia completo (12h)</option>
              <option value="PARCIAL">Parcial (horas na entrada ou na saída)</option>
            </select></label>
            <label class="field"><span>Dia</span><input type="date" data-bh-folga-data></label>
            <p class="hint" data-bh-folga-colegas hidden></p>
            <div class="row" data-bh-parcial hidden>
              <label class="field"><span>Horas a descontar</span><input type="text" inputmode="decimal" data-bh-folga-horas placeholder="Ex.: 1 ou 2,5"></label>
              <label class="field"><span>Horário do desconto</span><select data-bh-folga-momento>
                <option value="ENTRADA">Entrada (entra mais tarde)</option>
                <option value="SAIDA">Saída (sai mais cedo)</option>
              </select></label>
            </div>
            <label class="field"><span>Observação</span><input type="text" maxlength="200" data-bh-folga-obs placeholder="Opcional"></label>
            <div class="bh-acao-botoes">
              <button type="button" class="primary" data-bh-agendar>Agendar folga</button>
            </div>
            <p class="hint" data-bh-folga-dica>Desconta ${fmtHoras(HORAS_POR_DIA_BH)} (1 dia) e marca o dia em roxo na escala.</p>
          </section>
          <section class="bh-acao" ${paginaAcao === 1 ? '' : 'hidden'}>
            <label class="field"><span>Horas</span><input type="text" inputmode="decimal" data-bh-horas placeholder="Ex.: 8 ou 160"></label>
            <label class="field"><span>Observação</span><input type="text" maxlength="200" data-bh-obs placeholder="Opcional"></label>
            <div class="bh-acao-botoes">
              <button type="button" class="primary" data-bh-lancar="1">+ Lançar</button>
              <button type="button" class="danger" data-bh-lancar="-1">− Excluir horas</button>
            </div>
            <p class="hint">Lançar soma ao saldo (hora extra, backlog); Excluir horas desconta.</p>
          </section>
          <div class="bh-carrossel-pontos" aria-hidden="true">${PAGINAS_ACAO_BH.map(
            (_, i) => `<i class="${i === paginaAcao ? 'ativo' : ''}"></i>`
          ).join('')}</div>
        </div>
        <p class="form-error" data-bh-erro></p>

        <section>
          <span class="bh-rotulo">Histórico de lançamentos${lista.length ? ` <span class="bh-chip">${lista.length}</span>` : ''}</span>
          ${
            lista.length
              ? (() => {
                  let mesAnterior = null;
                  let faixaPar = false;
                  const linhas = lista
                    .map((l) => {
                      const mesL = l.data.slice(0, 7);
                      if (mesL !== mesAnterior) {
                        faixaPar = !faixaPar;
                        mesAnterior = mesL;
                      }
                      return `<tr class="${faixaPar ? 'bh-faixa-par' : ''}"><td class="muted">${
                        l.tipo === 'FOLGA'
                          ? '<i class="bh-ponto-folga" title="Agendada pelo Banco de Horas (está roxa na escala)"></i>'
                          : l.tipo === 'FOLGA_PARCIAL'
                            ? `<i class="bh-ponto-folga meio" title="Compensação parcial na ${l.momento === 'ENTRADA' ? 'entrada' : 'saída'} (meio quadrado roxo na escala)"></i>`
                            : ''
                      }${l.data.split('-').reverse().join('/')}</td><td class="bh-num ${
                        l.horas < 0 ? 'neg' : 'pos'
                      }">${fmtHorasSinal(l.horas)}</td><td>${esc(l.observacao || '')}</td><td class="actions"><button type="button" class="ghost danger icon" data-bh-del="${
                        l.id
                      }" data-bh-del-tipo="${l.tipo}" title="Excluir">✕</button></td></tr>`;
                    })
                    .join('');
                  return `<div class="bh-tabela-wrap bh-rolagem"><table class="list bh-historico"><thead><tr><th>Data</th><th class="bh-num">Horas</th><th>Observação</th><th></th></tr></thead><tbody>${linhas}</tbody></table></div>`;
                })()
              : '<p class="muted vazio">Nenhum lançamento ainda.</p>'
          }
        </section>
      </div>
      <footer><button type="button" data-cancel>Fechar</button></footer>`;
    $('[data-cancel]', dialogForm).onclick = () => dialog.close();
    // Carrossel: troca a página sem redesenhar o diálogo (preserva o que já foi digitado).
    const irParaPagina = (n) => {
      paginaAcao = (n + PAGINAS_ACAO_BH.length) % PAGINAS_ACAO_BH.length;
      dialogForm.querySelectorAll('.bh-carrossel .bh-acao').forEach((sec, i) => (sec.hidden = i !== paginaAcao));
      dialogForm.querySelectorAll('[data-bh-aba]').forEach((b, i) => {
        b.classList.toggle('ativa', i === paginaAcao);
        b.setAttribute('aria-selected', i === paginaAcao);
      });
      dialogForm.querySelectorAll('.bh-carrossel-pontos i').forEach((p, i) => p.classList.toggle('ativo', i === paginaAcao));
    };
    dialogForm.querySelectorAll('[data-bh-pag]').forEach((b) => (b.onclick = () => irParaPagina(paginaAcao + Number(b.dataset.bhPag))));
    dialogForm.querySelectorAll('[data-bh-aba]').forEach((b) => (b.onclick = () => irParaPagina(Number(b.dataset.bhAba))));
    // Saldo inicial por mês: Editar abre o campo na linha; Salvar grava (vazio remove o saldo do mês).
    dialogForm.querySelectorAll('[data-bh-inicial-editar]').forEach((btn) => {
      btn.onclick = () => {
        editandoMes = btn.dataset.bhInicialEditar;
        render();
        dialogForm.querySelector('[data-bh-inicial]').focus();
      };
    });
    // Adicionar mês: entra na tabela já em edição do saldo inicial (se o mês já existir, só abre a edição).
    $('[data-bh-add-mes]', dialogForm).onclick = () => {
      const novo = dialogForm.querySelector('[data-bh-novo-mes]').value;
      if (!/^\d{4}-\d{2}$/.test(novo)) return toast('Escolha o mês.', true);
      mesesAdicionados.add(novo);
      editandoMes = novo;
      render();
      dialogForm.querySelector('[data-bh-inicial]').focus();
    };
    // Remover mês: apaga o saldo inicial do mês. Lançamentos/folgas do mês não são apagados aqui — se houver,
    // o mês continua na tabela e é preciso excluí-los no histórico antes. O mês vigente fica sempre na tabela.
    dialogForm.querySelectorAll('[data-bh-mes-remover]').forEach((btn) => {
      btn.onclick = async () => {
        const ms = btn.dataset.bhMesRemover;
        const nome = rotuloMes(ms);
        const n = lancamentosDe(c.id, ms).length;
        if (n) {
          toast(`${nome} tem ${n} lançamento${n > 1 ? 's' : ''}. Exclua no histórico antes de remover o mês.`, true);
          return;
        }
        if (!confirm(`Remover ${nome} e o saldo inicial cadastrado?`)) return;
        try {
          if (saldoInicialBH(c.id, ms) !== null) {
            await api('PUT', '/banco-horas/saldos', { colaborador_id: c.id, mes: ms, saldo_inicial: '' });
            state.bhSaldos = await api('GET', '/banco-horas/saldos');
          }
          mesesAdicionados.delete(ms);
          render();
          renderBancoHoras();
          toast('Mês removido.');
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
    const cancelarEdicao = () => {
      // Mês adicionado e cancelado sem salvar some da tabela de novo.
      if (saldoInicialBH(c.id, editandoMes) === null) mesesAdicionados.delete(editandoMes);
      editandoMes = null;
      render();
    };
    const salvarInicial = async () => {
      try {
        const saldo_inicial = dialogForm.querySelector('[data-bh-inicial]').value;
        await api('PUT', '/banco-horas/saldos', { colaborador_id: c.id, mes: editandoMes, saldo_inicial });
        state.bhSaldos = await api('GET', '/banco-horas/saldos');
        editandoMes = null;
        render();
        renderBancoHoras();
        toast('Saldo inicial salvo.');
      } catch (err) {
        toast(err.message, true);
      }
    };
    if (editandoMes) {
      $('[data-bh-inicial-salvar]', dialogForm).onclick = salvarInicial;
      $('[data-bh-inicial-cancelar]', dialogForm).onclick = cancelarEdicao;
      dialogForm.querySelector('[data-bh-inicial]').onkeydown = (e) => {
        if (e.key === 'Enter') salvarInicial();
        if (e.key === 'Escape') {
          e.preventDefault(); // não fecha o diálogo, só cancela a edição
          cancelarEdicao();
        }
      };
    }
    // Lançar (+1) credita; Excluir horas (-1) debita o mesmo valor digitado. Valor inválido segue cru para o servidor validar.
    dialogForm.querySelectorAll('[data-bh-lancar]').forEach((btn) => {
      btn.onclick = async () => {
        const digitado = dialogForm.querySelector('[data-bh-horas]').value;
        const n = Number(digitado.replace(',', '.'));
        const horas = Number.isFinite(n) && digitado.trim() ? Number(btn.dataset.bhLancar) * Math.abs(n) : digitado;
        const observacao = dialogForm.querySelector('[data-bh-obs]').value;
        const erroEl = dialogForm.querySelector('[data-bh-erro]');
        erroEl.textContent = '';
        try {
          await api('POST', '/banco-horas', { colaborador_id: c.id, data: hojeStr(), horas, observacao });
          await carregarBancoHoras();
          render();
          renderBancoHoras();
          toast(horas < 0 ? 'Horas descontadas.' : 'Lançamento adicionado.');
        } catch (err) {
          erroEl.textContent = err.message;
        }
      };
    });
    // Agendar folga: escolhe o dia e desconta 1 dia (8h) fixo do saldo — sem precisar digitar horas.
    // É o único jeito de marcar FOLGA_BANCO (roxa) na escala; o pincel e o clique na célula não oferecem essa opção.
    // Tipo de desconto: Dia completo (quadrado roxo inteiro) ou Parcial (horas + entrada/saída, meio quadrado).
    const modoEl = dialogForm.querySelector('[data-bh-folga-modo]');
    modoEl.onchange = () => {
      const parcial = modoEl.value === 'PARCIAL';
      dialogForm.querySelector('[data-bh-parcial]').hidden = !parcial;
      dialogForm.querySelector('[data-bh-folga-dica]').textContent = parcial
        ? 'Desconta as horas informadas; a pessoa trabalha no dia e a escala mostra meio quadrado roxo (em cima = entrada, embaixo = saída).'
        : `Desconta ${fmtHoras(modoEl.value === 'DIA12' ? 12 : HORAS_POR_DIA_BH)} (1 dia) e marca o dia em roxo na escala.`;
    };
    const dataEl = dialogForm.querySelector('[data-bh-folga-data]');
    dataEl.onchange = () => {
      const colegasEl = dialogForm.querySelector('[data-bh-folga-colegas]');
      const data = dataEl.value;
      const colegas = data
        ? (state.bancoHoras || [])
            .filter((l) => l.data === data && ['FOLGA', 'FOLGA_PARCIAL'].includes(l.tipo) && l.colaborador_id !== c.id)
            .map((l) => porId(state.colaboradores, l.colaborador_id)?.nome)
            .filter(Boolean)
        : [];
      colegasEl.hidden = !colegas.length;
      colegasEl.textContent = colegas.length ? `Também com folga de banco nesse dia: ${colegas.join(', ')}.` : '';
    };
    $('[data-bh-agendar]', dialogForm).onclick = async () => {
      const data = dialogForm.querySelector('[data-bh-folga-data]').value;
      const observacao = dialogForm.querySelector('[data-bh-folga-obs]').value;
      const modo = modoEl.value;
      const erroEl = dialogForm.querySelector('[data-bh-erro]');
      erroEl.textContent = '';
      if (!data) {
        erroEl.textContent = 'Escolha o dia da folga.';
        return;
      }
      const corpo = { colaborador_id: c.id, data, observacao, modo };
      if (modo === 'PARCIAL') {
        corpo.horas = dialogForm.querySelector('[data-bh-folga-horas]').value;
        corpo.momento = dialogForm.querySelector('[data-bh-folga-momento]').value;
      }
      try {
        await api('POST', '/banco-horas/agendar-folga', corpo);
        await carregarBancoHoras();
        render();
        renderBancoHoras();
        toast(modo === 'PARCIAL' ? 'Compensação parcial agendada — meio quadrado roxo na escala.' : 'Folga agendada — já aparece roxa na escala.');
      } catch (err) {
        erroEl.textContent = err.message;
      }
    };
    dialogForm.querySelectorAll('[data-bh-del]').forEach((btn) => {
      btn.onclick = async () => {
        const mensagem =
          btn.dataset.bhDelTipo === 'FOLGA'
            ? 'Excluir esta folga agendada? Ela também vai sumir (roxa) da escala.'
            : btn.dataset.bhDelTipo === 'FOLGA_PARCIAL'
              ? 'Excluir esta compensação parcial? O meio quadrado roxo também sai da escala.'
              : 'Excluir este lançamento?';
        if (!confirm(mensagem)) return;
        try {
          await api('DELETE', `/banco-horas/${btn.dataset.bhDel}`);
          await carregarBancoHoras();
          render();
          renderBancoHoras();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
  };
  render();
  dialog.showModal();
}

// =====================================================================
// FÉRIAS PJ
// =====================================================================

// Colunas filtráveis da tabela de Férias PJ (nome já tem busca por texto).
const COLUNAS_FPJ = {
  torre: COLUNAS_ESCALA.torre,
  turno: COLUNAS_ESCALA.turno,
};

function passaFiltroFPJ(c, ignorar) {
  return passaFiltros(c, COLUNAS_FPJ, state.filtrosFPJ, ignorar);
}

function thFiltroFPJ(chave) {
  const col = COLUNAS_FPJ[chave];
  return `<th class="th-filtro">${col.rotulo} ${botaoFiltro(chave, state.filtrosFPJ)}</th>`;
}

const ehPJ = (c) => codigoDe(state.contratos, c.contrato_id).toUpperCase() === 'PJ';
const colaboradoresPJ = () => state.colaboradores.filter(ehPJ);

async function carregarFeriasPj() {
  state.feriasPj = await api('GET', '/ferias-pj');
}

// Meses completos entre o Mês início do colaborador e o mês de referência (ambos AAAA-MM).
function mesesDesde(mesInicio, mesRef) {
  if (!mesInicio) return 0;
  const [ai, mi] = mesInicio.split('-').map(Number);
  const [ar, mr] = mesRef.split('-').map(Number);
  return Math.max(0, (ar - ai) * 12 + (mr - mi));
}
// 15 dias por ano completo desde o Mês início, acumulativo, sem vencimento.
const anosFeriasPj = (c) => Math.floor(mesesDesde(c.mes_inicio, mesAtual()) / 12);
const diasAcumFeriasPj = (c) => anosFeriasPj(c) * 15;
const feriasPjDe = (colaboradorId) => (state.feriasPj || []).filter((f) => f.colaborador_id === colaboradorId);
const diasUsadosFeriasPj = (colaboradorId) => feriasPjDe(colaboradorId).reduce((n, f) => n + f.dias, 0);
const saldoFeriasPj = (c) => diasAcumFeriasPj(c) - diasUsadosFeriasPj(c.id);

function viewFeriasPj() {
  const f = state.filtroFPJ;
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Férias PJ</h1><p>Saldo acumulado: 15 dias a cada ano completo desde o Mês início, sem vencimento. Só colaboradores com Contrato PJ.</p></div>
    </div>
    <div class="toolbar">
      <input id="busca-fpj" type="search" placeholder="Buscar colaborador…" value="${esc(f.busca)}">
    </div>
    <div class="card list-wrap" id="lista-fpj"><div class="empty">Carregando…</div></div>`;
  $('#busca-fpj').oninput = (e) => {
    f.busca = e.target.value;
    renderFeriasPj();
  };
  carregarFeriasPj().then(renderFeriasPj).catch((e) => toast(e.message, true));
}

function renderFeriasPj() {
  const el = $('#lista-fpj');
  if (!el) return;
  const busca = state.filtroFPJ.busca.trim().toLowerCase();
  const lista = colaboradoresPJ()
    .filter((c) => (!busca || c.nome.toLowerCase().includes(busca)) && passaFiltroFPJ(c))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  if (!lista.length) {
    el.innerHTML = `<div class="empty">${colaboradoresPJ().length ? 'Nenhum colaborador encontrado.' : 'Nenhum colaborador com Contrato PJ cadastrado ainda.'}</div>`;
    return;
  }
  el.innerHTML = `<table class="list bh-tabela"><thead><tr>
      <th>Nome</th>${thFiltroFPJ('torre')}${thFiltroFPJ('turno')}<th title="Mês a partir do qual conta o 1º ano de férias">Mês início</th>
      <th title="15 dias por ano completo desde o Mês início">Dias acumulados</th><th>Dias usados</th><th>Saldo</th><th></th>
    </tr></thead><tbody>${lista
      .map((c) => {
        const saldo = saldoFeriasPj(c);
        const n = feriasPjDe(c.id).length;
        return `<tr class="${c.ativo ? '' : 'inativo'}" data-id="${c.id}">
          <td>${esc(c.nome)}</td>
          <td>${tagTorre(porId(state.torres, c.torre_id))}</td>
          <td>${tagTurno(porId(state.turnos, c.turno_id))}</td>
          <td>${esc(c.mes_inicio) || '<span class="muted">—</span>'}</td>
          <td class="bh-num">${diasAcumFeriasPj(c)}</td>
          <td class="bh-num">${diasUsadosFeriasPj(c.id)}</td>
          <td class="bh-num ${classeBH(saldo)}">${saldo}</td>
          <td class="actions"><button class="ghost" data-fpj-abrir="${c.id}">${n ? 'Ver agendamentos' : 'Agendar férias'}</button></td>
        </tr>`;
      })
      .join('')}</tbody></table>`;
  el.onclick = (e) => {
    const bf = e.target.closest('[data-filtro]');
    if (bf) {
      const chave = bf.dataset.filtro;
      const col = COLUNAS_FPJ[chave];
      return abrirFiltro(bf, {
        titulo: col.rotulo,
        valores: colaboradoresPJ().filter((c) => passaFiltroFPJ(c, chave)).map(col.valor),
        selecionados: state.filtrosFPJ[chave],
        aoAplicar(sel) {
          if (sel) state.filtrosFPJ[chave] = sel;
          else delete state.filtrosFPJ[chave];
          renderFeriasPj();
        },
      });
    }
    const b = e.target.closest('[data-fpj-abrir]');
    if (b) dialogFeriasPj(porId(state.colaboradores, Number(b.dataset.fpjAbrir)));
  };
}

// Dialog com o histórico de férias agendadas do colaborador e um formulário para agendar um novo período.
function dialogFeriasPj(c) {
  dialog.classList.add('larga');
  dialog.addEventListener('close', () => dialog.classList.remove('larga'), { once: true });
  dialogForm.onsubmit = (e) => e.preventDefault();
  const render = () => {
    const lista = feriasPjDe(c.id).sort((a, b) => b.id - a.id);
    const acumulados = diasAcumFeriasPj(c);
    const usados = diasUsadosFeriasPj(c.id);
    const saldo = acumulados - usados;
    dialogForm.innerHTML = `
      <header class="bh-head">
        <h2>${esc(c.nome)}</h2>
        <p class="muted">Férias PJ · Mês início ${c.mes_inicio ? esc(c.mes_inicio) : '—'}</p>
      </header>
      <div class="body">
        <div class="bh-resumo">
          <div class="bh-kpi"><span>Dias acumulados</span><strong>${acumulados}</strong><small>${anosFeriasPj(c)} ano(s) completo(s)</small></div>
          <div class="bh-kpi"><span>Dias usados</span><strong>${usados}</strong><small>agendados até hoje</small></div>
          <div class="bh-kpi bh-kpi-destaque"><span>Saldo</span><strong class="${classeBH(saldo)}">${saldo}</strong><small>dias</small></div>
        </div>

        <section class="bh-acao">
          <label class="field"><span>Data início</span><input type="date" data-fpj-inicio></label>
          <label class="field"><span>Data fim</span><input type="date" data-fpj-fim></label>
          <label class="field"><span>Observação</span><input type="text" maxlength="200" data-fpj-obs placeholder="Opcional"></label>
          <div class="bh-acao-botoes">
            <button type="button" class="primary" data-fpj-agendar>Agendar férias</button>
          </div>
          <p class="hint">Marca os dias do intervalo (inclusive fins de semana) como Férias na escala.</p>
        </section>
        <p class="form-error" data-fpj-erro></p>

        <section>
          <span class="bh-rotulo">Histórico de agendamentos${lista.length ? ` <span class="bh-chip">${lista.length}</span>` : ''}</span>
          ${
            lista.length
              ? `<div class="bh-tabela-wrap bh-rolagem"><table class="list bh-historico"><thead><tr><th>Início</th><th>Fim</th><th class="bh-num">Dias</th><th>Observação</th><th></th></tr></thead><tbody>${lista
                  .map(
                    (f) =>
                      `<tr><td>${f.data_inicio.split('-').reverse().join('/')}</td><td>${f.data_fim
                        .split('-')
                        .reverse()
                        .join('/')}</td><td class="bh-num">${f.dias}</td><td>${esc(f.observacao || '')}</td><td class="actions"><button type="button" class="ghost danger icon" data-fpj-del="${
                        f.id
                      }" title="Excluir">✕</button></td></tr>`
                  )
                  .join('')}</tbody></table></div>`
              : '<p class="muted vazio">Nenhum agendamento ainda.</p>'
          }
        </section>
      </div>
      <footer><button type="button" data-cancel>Fechar</button></footer>`;
    $('[data-cancel]', dialogForm).onclick = () => dialog.close();
    $('[data-fpj-agendar]', dialogForm).onclick = async () => {
      const data_inicio = dialogForm.querySelector('[data-fpj-inicio]').value;
      const data_fim = dialogForm.querySelector('[data-fpj-fim]').value;
      const observacao = dialogForm.querySelector('[data-fpj-obs]').value;
      const erroEl = dialogForm.querySelector('[data-fpj-erro]');
      erroEl.textContent = '';
      if (!data_inicio || !data_fim) {
        erroEl.textContent = 'Escolha a data início e a data fim.';
        return;
      }
      try {
        await api('POST', '/ferias-pj/agendar', { colaborador_id: c.id, data_inicio, data_fim, observacao });
        await carregarFeriasPj();
        render();
        renderFeriasPj();
        toast('Férias agendadas — já aparecem na escala.');
      } catch (err) {
        erroEl.textContent = err.message;
      }
    };
    dialogForm.querySelectorAll('[data-fpj-del]').forEach((btn) => {
      btn.onclick = async () => {
        if (!confirm('Excluir este agendamento de férias? Ele também vai sumir da escala.')) return;
        try {
          await api('DELETE', `/ferias-pj/${btn.dataset.fpjDel}`);
          await carregarFeriasPj();
          render();
          renderFeriasPj();
        } catch (err) {
          toast(err.message, true);
        }
      };
    });
  };
  render();
  dialog.showModal();
}

// =====================================================================
// CADASTROS: TORRES E TURNOS
// =====================================================================

// Tela de cadastro genérica: lista + formulário em dialog.
// Um bloco de cadastro (título, botão "+ Novo" e tabela) desenhado dentro de `alvo`.
function telaCadastro({ titulo, subtitulo, recurso, novo, colunas, linha, form, corpo, emUso, excluirConfirmar, ordenar, filtrar, aoAbrir }, alvo = main) {
  alvo.innerHTML = `
    <div class="bloco-head">
      <div><h2>${esc(titulo)}</h2><p class="muted">${esc(subtitulo)}</p></div>
      <button class="primary" data-novo>+ ${esc(novo)}</button>
    </div>
    <div class="card list-wrap" data-lista></div>`;
  const listaEl = $('[data-lista]', alvo);

  const lista = () => {
    const itens = filtrar ? state[recurso].filter(filtrar) : [...state[recurso]];
    return ordenar ? itens.sort(ordenar) : itens;
  };
  const render = () => {
    const el = listaEl;
    if (!lista().length) {
      el.innerHTML = '<div class="empty">Nada cadastrado ainda.</div>';
      return;
    }
    el.innerHTML = `<table class="list"><thead><tr>${colunas.map((c) => `<th>${c}</th>`).join('')}<th></th></tr></thead>
      <tbody>${lista()
        .map(
          (x) => `<tr class="${x.ativo ? '' : 'inativo'}">${linha(x)
            .map((v) => `<td>${v}</td>`)
            .join('')}<td class="actions">
            <button class="ghost" data-edit="${x.id}">Editar</button>
            <button class="ghost danger" data-del="${x.id}">Excluir</button></td></tr>`
        )
        .join('')}</tbody></table>`;
  };

  const abrir = (x = null) =>
    abrirDialog({
      titulo: x ? `Editar ${novo.toLowerCase()}` : novo,
      corpo: corpo(x),
      aoAbrir,
      async onSubmit(f) {
        await api(x ? 'PUT' : 'POST', x ? `/${recurso}/${x.id}` : `/${recurso}`, form(f));
        await carregarBase();
        atualizarCadastros();
        toast('Salvo.');
      },
    });

  $('[data-novo]', alvo).onclick = () => abrir();
  listaEl.onclick = async (e) => {
    const ed = e.target.closest('[data-edit]');
    if (ed) return abrir(porId(lista(), Number(ed.dataset.edit)));
    const del = e.target.closest('[data-del]');
    if (!del) return;
    const x = porId(lista(), Number(del.dataset.del));
    if (emUso?.(x)) return toast(`${x.codigo} está em uso por colaboradores. Desative em vez de excluir.`, true);
    if (!confirm(excluirConfirmar ? excluirConfirmar(x) : `Excluir ${x.codigo}?`)) return;
    try {
      await api('DELETE', `/${recurso}/${x.id}`);
      await carregarBase();
      atualizarCadastros();
      toast('Excluído.');
    } catch (err) {
      toast(err.message, true);
    }
  };
  render();
}

const camposComuns = (x, corPadrao) => `
  <div class="row">
    <label class="field"><span>Código *</span><input name="codigo" required maxlength="10" value="${esc(x?.codigo)}" style="text-transform:uppercase"></label>
    <label class="field"><span>Nome</span><input name="nome" maxlength="80" value="${esc(x?.nome)}"></label>
  </div>
  <label class="field"><span>Cor da tag</span><input type="color" name="cor" value="${esc(x?.cor || corPadrao)}"></label>`;

function viewTorres(alvo) {
  const contar = (t) => state.colaboradores.filter((c) => c.torre_id === t.id).length;
  const contarSA = (t) => state.colaboradores.filter((c) => c.sobreaviso_torre_id === t.id).length;
  telaCadastro({
    titulo: 'Torres',
    subtitulo: 'Times de atendimento. Marque as que possuem sobreaviso para habilitar a tag de sobreaviso.',
    recurso: 'torres',
    filtrar: (t) => !t.so_sobreaviso,
    novo: 'Nova torre',
    colunas: ['Ordem', 'Tag', 'Nome', 'Sobreaviso', 'Colaboradores', 'Status'],
    linha: (t) => [
      t.ordem,
      tagTorre(t),
      esc(t.nome),
      t.permite_sobreaviso
        ? `Sim <span class="muted">(${contarSA(t)} habilitados)</span>${
            t.padrao_sobreaviso ? `<div class="muted serie-txt">Série: ${esc(descreverSerie(t.padrao_sobreaviso))}</div>` : ''
          }`
        : '<span class="muted">Não</span>',
      contar(t),
      t.ativo ? 'Ativa' : 'Inativa',
    ],
    // Sem emUso: Torre pode ser excluída mesmo em uso — quem estiver com ela atrelada fica com o campo em
    // branco (o backend zera torre_id/sobreaviso_torre_id em vez de bloquear).
    excluirConfirmar: (t) => {
      const n = contar(t) + contarSA(t);
      return n > 0 ? `Excluir ${t.codigo}? ${n} colaborador(es) usam essa torre e ficarão sem torre definida.` : `Excluir ${t.codigo}?`;
    },
    aoAbrir: ligarEditorSerie,
    corpo: (t) => `${camposComuns(t, '#2563eb')}
      <label class="field"><span>Ordem de exibição</span><input type="number" name="ordem" min="0" step="1" value="${esc(t?.ordem ?? torresReais().length + 1)}"></label>
      <label class="check"><input type="checkbox" name="permite_sobreaviso" ${t?.permite_sobreaviso ? 'checked' : ''}> Possui sobreaviso</label>
      <label class="check"><input type="checkbox" name="sobreaviso_visivel" ${!t || t.sobreaviso_visivel ? 'checked' : ''}> Mostrar o sobreaviso na escala</label>
      ${editorSerieHtml(t?.padrao_sobreaviso)}
      <label class="check"><input type="checkbox" name="ativo" ${!t || t.ativo ? 'checked' : ''}> Ativa</label>
      ${t?.permite_sobreaviso ? '<p class="hint">Desmarcar o sobreaviso remove a tag dos colaboradores e apaga os plantões desta torre.</p>' : ''}`,
    form: (f) => ({
      codigo: valor(f, 'codigo'),
      nome: valor(f, 'nome'),
      cor: valor(f, 'cor'),
      permite_sobreaviso: marcado(f, 'permite_sobreaviso'),
      sobreaviso_visivel: marcado(f, 'sobreaviso_visivel'),
      padrao_sobreaviso: valor(f, 'padrao_sobreaviso'),
      ordem: valor(f, 'ordem'),
      ativo: marcado(f, 'ativo'),
    }),
  }, alvo);
}

function viewTurnos(alvo) {
  const contar = (t) => state.colaboradores.filter((c) => c.turno_id === t.id).length;
  telaCadastro({
    titulo: 'Turnos',
    subtitulo: 'Horários de trabalho. O padrão define como a escala é gerada automaticamente.',
    recurso: 'turnos',
    // Ordem manual (campo "Ordem de exibição"); empate (turnos antigos, todos com ordem 99) cai no critério
    // antigo: agrupa pelo padrão da escala (5x2, 6x1, 12x36, livre) e, dentro dele, pelo horário de início.
    ordenar: (a, b) => (a.ordem ?? 99) - (b.ordem ?? 99) || ORDEM_PADRAO.indexOf(a.padrao) - ORDEM_PADRAO.indexOf(b.padrao) || a.inicio.localeCompare(b.inicio),
    novo: 'Novo turno',
    colunas: ['Ordem', 'Tag', 'Nome', 'Horário', 'Duração', 'Padrão', 'Colaboradores', 'Status'],
    linha: (t) => [
      t.ordem,
      tagTurno(t),
      esc(t.nome),
      `${t.inicio} às ${t.fim}`,
      duracao(t.inicio, t.fim),
      esc(PADROES[t.padrao]),
      contar(t),
      t.ativo ? 'Ativo' : 'Inativo',
    ],
    // Sem emUso: Turno pode ser excluído mesmo em uso — quem estiver com ele atrelado fica com o campo em
    // branco (o backend zera turno_id/turno_fds_id em vez de bloquear).
    excluirConfirmar: (t) => (contar(t) > 0 ? `Excluir ${t.codigo}? ${contar(t)} colaborador(es) usam esse turno e ficarão sem turno definido.` : `Excluir ${t.codigo}?`),
    corpo: (t) => `${camposComuns(t, '#0ea5e9')}
      <div class="row">
        <label class="field"><span>Início *</span><input type="time" name="inicio" required value="${esc(t?.inicio)}"></label>
        <label class="field"><span>Fim *</span><input type="time" name="fim" required value="${esc(t?.fim)}"></label>
      </div>
      <label class="field"><span>Padrão de escala</span><select name="padrao">${Object.entries(PADROES)
        .map(([k, v]) => `<option value="${k}" ${(t?.padrao || '5x2') === k ? 'selected' : ''}>${v}</option>`)
        .join('')}</select></label>
      <label class="field"><span>Ordem de exibição</span><input type="number" name="ordem" min="0" step="1" value="${esc(t?.ordem ?? state.turnos.length + 1)}"></label>
      <label class="check"><input type="checkbox" name="ativo" ${!t || t.ativo ? 'checked' : ''}> Ativo</label>`,
    form: (f) => ({
      codigo: valor(f, 'codigo'),
      nome: valor(f, 'nome'),
      inicio: valor(f, 'inicio'),
      fim: valor(f, 'fim'),
      cor: valor(f, 'cor'),
      padrao: valor(f, 'padrao'),
      ordem: valor(f, 'ordem'),
      ativo: marcado(f, 'ativo'),
    }),
  }, alvo);
}

// ---------- início ----------

// Cadastros simples (código, nome, cor, ordem, ativo) usados como tag do colaborador: Mesas e Contratos.
function telaCadastroSimples({ titulo, subtitulo, recurso, campo, novo, feminino, cor, tag, contar: contarCustom }, alvo) {
  // mesas passa `contar` porque agora é multivalor (mesa_ids), não uma coluna escalar do colaborador.
  const contar = contarCustom || ((x) => state.colaboradores.filter((c) => c[campo] === x.id).length);
  const ativo = feminino ? ['Ativa', 'Inativa'] : ['Ativo', 'Inativo'];
  telaCadastro({
    titulo,
    subtitulo,
    recurso,
    novo,
    colunas: ['Ordem', 'Tag', 'Nome', 'Colaboradores', 'Status'],
    linha: (x) => [x.ordem, tag(x), esc(x.nome), contar(x), x.ativo ? ativo[0] : ativo[1]],
    // Sem emUso: pode excluir mesmo em uso — quem estiver com essa tag atrelada fica sem ela (o backend zera
    // o vínculo em vez de bloquear).
    excluirConfirmar: (x) => (contar(x) > 0 ? `Excluir ${x.codigo}? ${contar(x)} colaborador(es) usam essa tag e ficarão sem ela.` : `Excluir ${x.codigo}?`),
    corpo: (x) => `${camposComuns(x, cor)}
      <label class="field"><span>Ordem de exibição</span><input type="number" name="ordem" min="0" step="1" value="${esc(
        x?.ordem ?? state[recurso].length + 1
      )}"></label>
      <label class="check"><input type="checkbox" name="ativo" ${!x || x.ativo ? 'checked' : ''}> ${ativo[0]}</label>`,
    form: (f) => ({
      codigo: valor(f, 'codigo'),
      nome: valor(f, 'nome'),
      cor: valor(f, 'cor'),
      ordem: valor(f, 'ordem'),
      ativo: marcado(f, 'ativo'),
    }),
  }, alvo);
}

function viewMesas(alvo) {
  telaCadastroSimples({
    titulo: 'Mesas',
    subtitulo: 'Mesas de trabalho. Cada colaborador pode ter várias mesas, exibidas como tags.',
    recurso: 'mesas',
    campo: 'mesa_id',
    contar: (x) => state.colaboradores.filter((c) => c.mesa_ids?.includes(x.id)).length,
    novo: 'Nova mesa',
    feminino: true,
    cor: '#0f766e',
    tag: tagMesa,
  }, alvo);
}

function viewContratos(alvo) {
  telaCadastroSimples({
    titulo: 'Contratos',
    subtitulo: 'Contratos dos colaboradores. Cada colaborador pode ter um contrato, exibido como tag.',
    recurso: 'contratos',
    campo: 'contrato_id',
    novo: 'Novo contrato',
    feminino: false,
    cor: '#b45309',
    tag: tagContrato,
  }, alvo);
}

// Cadastros → Sobreaviso: uma linha por torre com sobreaviso, com o interruptor que mostra/oculta
// a seção dela na escala e no Excel (grava na hora; os lançamentos não são apagados).
function viewSobreaviso(alvo = main) {
  const torresSA = state.torres.filter((t) => t.permite_sobreaviso);
  const habilitados = (t) => state.colaboradores.filter((c) => c.ativo && c.sobreaviso_torre_id === t.id).length;
  alvo.innerHTML = `
    <div class="bloco-head">
      <div><h2>Sobreaviso</h2><p class="muted">Horário, série fixa e visibilidade do sobreaviso de cada torre. Oculto, ele some da escala e do Excel, sem apagar os lançamentos. Cada sobreaviso novo ganha a própria seção na escala.</p></div>
      <button class="primary" data-novo-sa>+ Novo sobreaviso</button>
    </div>
    <div class="card list-wrap" data-lista>${
      torresSA.length
        ? `<table class="list"><thead><tr><th>Sobreaviso</th><th>Nome</th><th>Horário</th><th>Série fixa</th><th>Habilitados</th><th>Na escala</th><th></th></tr></thead>
          <tbody>${torresSA
            .map(
              (t) => `<tr class="${t.ativo ? '' : 'inativo'}">
                <td>${tagSobreaviso(t)}</td>
                <td>${esc(t.nome)}</td>
                <td class="nowrap">${
                  t.sobreaviso_inicio ? esc(horarioSobreaviso(t)) : '<span class="muted">não definido</span>'
                } <button class="ghost icon" data-horario="${t.id}" title="Editar o horário do sobreaviso ${esc(t.codigo)}">✎</button></td>
                <td>${t.padrao_sobreaviso ? esc(descreverSerie(t.padrao_sobreaviso)) : '<span class="muted">—</span>'} <button class="ghost icon" data-serie-fixa="${
                  t.id
                }" title="Editar a série fixa do sobreaviso ${esc(t.codigo)}">✎</button></td>
                <td>${habilitados(t)}</td>
                <td><label class="interruptor" title="Mostrar ou ocultar o sobreaviso ${esc(t.codigo)} na escala">
                  <input type="checkbox" data-sa-visivel="${t.id}" ${t.sobreaviso_visivel ? 'checked' : ''}><span></span>${
                    t.sobreaviso_visivel ? 'Visível' : 'Oculto'
                  }</label></td>
                <td class="actions nowrap">${
                  t.so_sobreaviso
                    ? `<button class="ghost" data-editar-sa="${t.id}">Editar</button><button class="ghost danger" data-excluir-sa="${t.id}">Excluir</button>`
                    : `<span class="muted" title="Sobreaviso de uma torre: edite em Torres">torre</span> <button class="ghost danger" data-remover-sa="${t.id}" title="Remove só o sobreaviso; a torre continua em Torres">Excluir</button>`
                }</td>
              </tr>`
            )
            .join('')}</tbody></table>`
        : '<div class="empty">Nenhum sobreaviso. Crie um em "+ Novo sobreaviso" ou marque "Possui sobreaviso" numa torre.</div>'
    }</div>`;
  const listaEl = $('[data-lista]', alvo);

  $('[data-novo-sa]', alvo).onclick = () => dialogNovoSobreaviso();
  listaEl.onclick = async (e) => {
    const ed = e.target.closest('[data-editar-sa]');
    if (ed) return dialogNovoSobreaviso(porId(state.torres, Number(ed.dataset.editarSa)));
    const ex = e.target.closest('[data-excluir-sa]');
    if (ex) {
      const t = porId(state.torres, Number(ex.dataset.excluirSa));
      const n = habilitados(t);
      if (!confirm(`Excluir o sobreaviso ${t.codigo}?${n ? ` ${n} colaborador(es) ficarão sem esse sobreaviso.` : ''} Os lançamentos dele na escala também serão apagados.`)) return;
      try {
        await api('DELETE', `/torres/${t.id}`);
        await carregarBase();
        toast(`Sobreaviso ${t.codigo} excluído.`);
        atualizarCadastros();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    const rm = e.target.closest('[data-remover-sa]');
    if (rm) {
      const t = porId(state.torres, Number(rm.dataset.removerSa));
      const n = habilitados(t);
      if (!confirm(`Remover o sobreaviso de ${t.codigo}?${n ? ` ${n} colaborador(es) ficarão sem esse sobreaviso.` : ''} A torre continua existindo (edite em Torres). Pra reativar, marque "Possui sobreaviso" lá.`)) return;
      try {
        await api('PUT', `/torres/${t.id}`, { ...t, permite_sobreaviso: false });
        await carregarBase();
        toast(`Sobreaviso de ${t.codigo} removido.`);
        atualizarCadastros();
      } catch (err) {
        toast(err.message, true);
      }
      return;
    }
    const b = e.target.closest('[data-horario]');
    if (b) dialogHorarioSobreaviso(porId(state.torres, Number(b.dataset.horario)));
    const s = e.target.closest('[data-serie-fixa]');
    if (s) dialogSerieFixa(porId(state.torres, Number(s.dataset.serieFixa)));
  };
  listaEl.onchange = async (e) => {
    const inp = e.target.closest('[data-sa-visivel]');
    if (!inp) return;
    const t = porId(state.torres, Number(inp.dataset.saVisivel));
    inp.disabled = true;
    try {
      await api('PUT', `/torres/${t.id}`, { ...t, sobreaviso_visivel: inp.checked });
      await carregarBase();
      toast(`Sobreaviso ${t.codigo} ${inp.checked ? 'visível' : 'oculto'} na escala.`);
    } catch (err) {
      toast(err.message, true);
    }
    atualizarCadastros();
  };
}

function dialogHorarioSobreaviso(t) {
  abrirDialog({
    titulo: `Horário do sobreaviso ${t.codigo}`,
    corpo: `
      <div class="row">
        <label class="field"><span>Início</span><input type="time" name="inicio" value="${esc(t.sobreaviso_inicio)}"></label>
        <label class="field"><span>Fim</span><input type="time" name="fim" value="${esc(t.sobreaviso_fim)}"></label>
      </div>
      <p class="hint">Aparece na coluna Horário da tabela de sobreaviso, na escala e no Excel. Deixe os dois vazios para não exibir.</p>`,
    async onSubmit(form) {
      await api('PUT', `/torres/${t.id}`, { ...t, sobreaviso_inicio: valor(form, 'inicio'), sobreaviso_fim: valor(form, 'fim') });
      await carregarBase();
      atualizarCadastros();
      toast(`Horário do sobreaviso ${t.codigo} salvo.`);
    },
  });
}

// Cria (ou edita) um sobreaviso avulso, que não é torre de colaborador: ganha uma seção própria na escala,
// no mesmo padrão das torres com sobreaviso. Os colaboradores entram pela coluna Sobreaviso.
function dialogNovoSobreaviso(t) {
  abrirDialog({
    titulo: t ? `Sobreaviso ${t.codigo}` : 'Novo sobreaviso',
    corpo: `${camposComuns(t, '#7c3aed')}
      <div class="row">
        <label class="field"><span>Início</span><input type="time" name="inicio" value="${esc(t?.sobreaviso_inicio || '')}"></label>
        <label class="field"><span>Fim</span><input type="time" name="fim" value="${esc(t?.sobreaviso_fim || '')}"></label>
      </div>
      ${editorSerieHtml(t?.padrao_sobreaviso)}
      <label class="check"><input type="checkbox" name="sobreaviso_visivel" ${!t || t.sobreaviso_visivel ? 'checked' : ''}> Mostrar na escala</label>
      <label class="check"><input type="checkbox" name="ativo" ${!t || t.ativo ? 'checked' : ''}> Ativo</label>
      <p class="hint">Depois de criar, habilite os colaboradores na coluna Sobreaviso da tela Colaboradores.</p>`,
    aoAbrir: ligarEditorSerie,
    async onSubmit(form) {
      const corpo = {
        codigo: valor(form, 'codigo'),
        nome: valor(form, 'nome'),
        cor: valor(form, 'cor'),
        sobreaviso_inicio: valor(form, 'inicio'),
        sobreaviso_fim: valor(form, 'fim'),
        padrao_sobreaviso: valor(form, 'padrao_sobreaviso'),
        sobreaviso_visivel: marcado(form, 'sobreaviso_visivel'),
        ativo: marcado(form, 'ativo'),
        so_sobreaviso: true,
        permite_sobreaviso: true,
      };
      if (t) await api('PUT', `/torres/${t.id}`, corpo);
      else await api('POST', '/torres', { ...corpo, ordem: Math.max(0, ...state.torres.map((x) => x.ordem || 0)) + 1 });
      await carregarBase();
      atualizarCadastros();
      toast(`Sobreaviso ${corpo.codigo.toUpperCase()} ${t ? 'salvo' : 'criado'}.`);
    },
  });
}

// Série fixa do sobreaviso da torre (a do pincel "Série fixa"), editada direto no bloco Sobreaviso.
function dialogSerieFixa(t) {
  abrirDialog({
    titulo: `Série fixa do sobreaviso ${t.codigo}`,
    corpo: `${editorSerieHtml(t.padrao_sobreaviso)}
      <p class="hint">Aplicada pelo pincel "Série fixa" a partir do dia clicado. Deixe 0 dias para a torre ficar sem série fixa.</p>`,
    aoAbrir: ligarEditorSerie,
    async onSubmit(form) {
      await api('PUT', `/torres/${t.id}`, { ...t, padrao_sobreaviso: valor(form, 'padrao_sobreaviso') });
      await carregarBase();
      atualizarCadastros();
      toast(`Série fixa do sobreaviso ${t.codigo} salva.`);
    },
  });
}

// ---------- Cadastros: todos os blocos numa tela só ----------

// =====================================================================
// CADASTROS: ESCALA EXTRAORDINÁRIA
// =====================================================================
// Independente da escala real (nunca lê/escreve `escala`). É só "neste período, este
// turno tem estas pessoas"; aparece em Escala de Equipe na aba "Extraordinária".

async function carregarEscalasExtra() {
  const lista = await api('GET', '/escalas-extraordinarias');
  state.escalasExtra = await Promise.all(lista.map((e) => api('GET', `/escalas-extraordinarias/${e.id}`)));
}

// Depois de criar/editar/excluir uma escala extraordinária, atualiza onde quer que esteja sendo vista:
// o bloco em Cadastros (se aberto) e/ou a aba "Extraordinária" da Escala de Equipe (se aberta).
async function refrescarEscalaExtraUI() {
  try {
    await carregarEscalasExtra();
    if ($('#bloco-escalas-extraordinarias')) atualizarCadastros();
    if (state.escala) {
      await carregarPeriodosExtraDoMes();
      await carregarEscalaExtraDoMes();
      if ($('#grid')) renderGrade();
    }
  } catch (e) {
    toast(e.message, true);
  }
}

function viewEscalasExtraordinarias(alvo = main) {
  if (!state.escalasExtra) {
    alvo.innerHTML = '<div class="empty">Carregando…</div>';
    carregarEscalasExtra()
      .then(() => viewEscalasExtraordinarias(alvo))
      .catch((e) => toast(e.message, true));
    return;
  }
  const lista = [...state.escalasExtra].sort((a, b) => b.data_inicio.localeCompare(a.data_inicio));
  alvo.innerHTML = `
    <div class="bloco-head">
      <div><h2>Escala Extraordinária</h2><p class="muted">Escala à parte para um período (mês inteiro ou parcial), sem as regras normais de torre/turno. Não mexe na escala real; aparece em Escala de Equipe, aba "Extraordinária".</p></div>
      <button class="primary" data-nova-ee>+ Nova escala extraordinária</button>
    </div>
    <div class="card list-wrap" data-lista>${
      lista.length
        ? `<table class="list"><thead><tr><th>Nome</th><th>Período</th><th>Turnos</th><th>Pessoas</th><th></th></tr></thead>
          <tbody>${lista
            .map(
              (e) => `<tr>
                <td>${esc(e.nome || '—')}</td>
                <td class="nowrap">${esc(periodoExtraFmt(e))}</td>
                <td>${e.turnos.length}</td>
                <td>${e.turnos.reduce((n, g) => n + g.colaborador_ids.length, 0)}</td>
                <td class="actions">
                  <button class="ghost" data-ee-editar="${e.id}">Abrir na Escala</button>
                  <button class="ghost danger icon" data-ee-excluir="${e.id}" title="Excluir">✕</button>
                </td>
              </tr>`
            )
            .join('')}</tbody></table>`
        : '<div class="empty">Nenhuma escala extraordinária ainda.</div>'
    }</div>`;
  $('[data-nova-ee]', alvo).onclick = () => dialogNovaEscalaExtra();
  alvo.querySelector('[data-lista]').onclick = (e) => {
    const ed = e.target.closest('[data-ee-editar]');
    if (ed) {
      const ee = state.escalasExtra.find((x) => x.id === Number(ed.dataset.eeEditar));
      if (ee) irParaEscalaExtra(ee.data_inicio.slice(0, 7));
      return;
    }
    const del = e.target.closest('[data-ee-excluir]');
    if (del) {
      if (!confirm('Excluir esta escala extraordinária e tudo dentro dela?')) return;
      api('DELETE', `/escalas-extraordinarias/${del.dataset.eeExcluir}`)
        .then(() => carregarEscalasExtra())
        .then(atualizarCadastros)
        .then(() => toast('Escala extraordinária excluída.'))
        .catch((err) => toast(err.message, true));
    }
  };
}

// Leva pra Escala de Equipe, aba "Extraordinária", no mês informado — é lá que se edita agora (sem diálogo).
function irParaEscalaExtra(mes) {
  state.mes = mes;
  state.agrupar = 'extra';
  salvarPreferencia('agrupar', 'extra');
  if (location.hash === '#escala') rota();
  else location.hash = '#escala';
}

function dialogNovaEscalaExtra() {
  abrirDialog({
    titulo: 'Nova escala extraordinária',
    corpo: `
      <label class="field"><span>Nome</span><input name="nome" maxlength="80" placeholder="Opcional"></label>
      <div class="row">
        <label class="field"><span>Data início *</span><input name="data_inicio" type="date" required value="${esc(`${state.mes}-01`)}"></label>
        <label class="field"><span>Data fim *</span><input name="data_fim" type="date" required></label>
      </div>`,
    async onSubmit(form) {
      const ee = await api('POST', '/escalas-extraordinarias', {
        nome: valor(form, 'nome'),
        data_inicio: valor(form, 'data_inicio'),
        data_fim: valor(form, 'data_fim'),
      });
      // Já na Escala, na aba Extraordinária: só atualiza ali mesmo. Senão (ex.: veio de Cadastros), vai pra
      // lá — é lá que se adiciona colaborador e turno agora, direto na tela, sem diálogo.
      if (state.agrupar === 'extra' && $('#grid')) await refrescarEscalaExtraUI();
      else irParaEscalaExtra(ee.data_inicio.slice(0, 7));
      toast('Escala extraordinária criada.');
    },
  });
}

const BLOCOS_CADASTRO = [
  ['torres', 'Torres', viewTorres],
  ['turnos', 'Turnos', viewTurnos],
  ['mesas', 'Mesas', viewMesas],
  ['contratos', 'Contratos', viewContratos],
  ['sobreaviso', 'Sobreaviso', viewSobreaviso],
  ['escalas-extraordinarias', 'Escala Extraordinária', viewEscalasExtraordinarias],
];

// Cada bloco é uma lista alternada: clicar no título abre/fecha o conteúdo logo abaixo.
// Os blocos abertos ficam guardados no navegador.
function viewCadastros(foco) {
  const abertos = new Set(lerPreferencia('cadastrosAbertos', '').split(',').filter(Boolean));
  if (foco) abertos.add(foco);
  main.innerHTML = `
    <div class="page-head">
      <div><h1>Cadastros</h1><p>Torres, turnos, mesas, contratos, sobreaviso e escalas extraordinárias num só lugar. Clique num item para abrir ou fechar.</p></div>
    </div>
    ${BLOCOS_CADASTRO.map(
      ([id, nome]) =>
        `<details class="bloco-cadastro" data-bloco="${id}" ${abertos.has(id) ? 'open' : ''}>
          <summary>${esc(nome)}</summary>
          <div class="bloco-corpo" id="bloco-${id}"></div>
        </details>`
    ).join('')}`;
  for (const [id, , desenhar] of BLOCOS_CADASTRO) desenhar($(`#bloco-${id}`));
  main.querySelectorAll('details.bloco-cadastro').forEach((d) =>
    d.addEventListener('toggle', () => {
      if (d.open) abertos.add(d.dataset.bloco);
      else abertos.delete(d.dataset.bloco);
      salvarPreferencia('cadastrosAbertos', [...abertos].join(','));
    })
  );
  if (foco) $(`#bloco-${foco}`)?.closest('details').scrollIntoView({ block: 'start' });
}

// Depois de salvar em qualquer bloco, redesenha todos (um afeta o outro, ex.: torre ↔ sobreaviso) sem perder a rolagem.
function atualizarCadastros() {
  const y = window.scrollY;
  viewCadastros();
  window.scrollTo(0, y);
}

// ---------- login e sessão ----------

function telaLogin() {
  state.usuario = null;
  document.body.classList.add('deslogado');
  $('#usuario').hidden = true;
  main.innerHTML = `
    <div class="login">
      <form class="card login-card" id="form-login">
        <div class="brand"><span class="brand-logo">▦</span><span>Escala</span></div>
        <h1>Entrar</h1>
        <p class="muted">Use o seu e-mail cadastrado na escala.</p>
        <label class="field"><span>E-mail</span><input name="email" type="email" autocomplete="username" required></label>
        <label class="field"><span>Senha</span><input name="senha" type="password" autocomplete="current-password" required></label>
        <p class="form-error"></p>
        <button class="primary" type="submit">Entrar</button>
      </form>
    </div>`;
  const form = $('#form-login');
  form.elements.email.focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    btn.disabled = true;
    try {
      const sessao = await api('POST', '/login', { email: valor(form, 'email'), senha: valor(form, 'senha') });
      await iniciarApp(sessao);
    } catch (err) {
      $('.form-error', form).textContent = err.message;
      btn.disabled = false;
    }
  };
}

function renderUsuario() {
  const el = $('#usuario');
  const u = state.usuario;
  // Itens "Colaboradores", "Banco de Horas" e "Férias PJ" do menu só para admins.
  for (const v of ['colaboradores', 'banco-horas', 'ferias-pj']) {
    const item = document.querySelector(`nav a[data-view="${v}"]`);
    if (item) item.hidden = !u?.admin;
  }
  el.hidden = !u;
  if (!u) return;
  el.innerHTML = `
    <div class="usuario-nome" title="${esc(u.email)}">${esc(u.nome)}${u.admin ? ' <span class="muted">· admin</span>' : ''}</div>
    <button class="ghost" id="btn-senha"><span class="nav-icone">⚿</span><span class="nav-rotulo">Trocar senha</span></button>
    <button class="ghost" id="btn-sair"><span class="nav-icone">↪</span><span class="nav-rotulo">Sair</span></button>`;
  $('#btn-senha').onclick = dialogTrocarSenha;
  $('#btn-sair').onclick = async () => {
    await api('POST', '/logout').catch(() => {});
    telaLogin();
  };
}

function dialogTrocarSenha() {
  abrirDialog({
    titulo: 'Trocar senha',
    confirmar: 'Salvar senha',
    corpo: `
      <label class="field"><span>Senha atual</span><input name="atual" type="password" autocomplete="current-password" required></label>
      <label class="field"><span>Nova senha (mínimo 8 caracteres)</span><input name="nova" type="password" autocomplete="new-password" minlength="8" required></label>
      <label class="field"><span>Repita a nova senha</span><input name="repetir" type="password" autocomplete="new-password" required></label>`,
    async onSubmit(form) {
      if (valor(form, 'nova') !== valor(form, 'repetir')) throw new Error('As novas senhas não conferem.');
      await api('POST', '/senha', { atual: valor(form, 'atual'), nova: valor(form, 'nova') });
      state.usuario.senhaPadrao = false;
      toast('Senha alterada.');
    },
  });
}

async function iniciarApp(sessao) {
  state.usuario = sessao;
  document.body.classList.remove('deslogado');
  renderUsuario();
  await carregarBase();
  rota();
  if (sessao.senhaPadrao) toast('Você está usando a senha padrão. Troque em "Trocar senha", no menu.');
}

fetch('/api/sessao')
  .then(async (r) => {
    if (r.status === 401) return telaLogin();
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).erro || `HTTP ${r.status}`);
    await iniciarApp(await r.json());
  })
  .catch((e) => {
    main.innerHTML = `<div class="empty">Não foi possível conectar ao servidor: ${esc(e.message)}</div>`;
  });
