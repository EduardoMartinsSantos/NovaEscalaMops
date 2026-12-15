// API da escala: regras de negócio, login e roteamento.
// handler(req, res) atende /api/* — usado pelo servidor local (server.js) e pela função da Vercel (api/index.js).
const { q, um, exec, transacao, preparar } = require('./db');
const { HttpError } = require('./erros');
const auth = require('./auth');

// ---------- utilitários ----------

// FOLGA_BANCO: folga financiada pelo banco de horas. FERIAS_PJ: férias agendadas pelo painel de Férias PJ.
// Nenhuma das duas entra nas opções manuais da escala (nem pincel, nem o clique na célula) — só são criadas
// pelos próprios painéis (agendarFolgaBanco / agendarFeriasPj).
const TIPOS = ['TURNO', 'FOLGA', 'FOLGA_BANCO', 'FERIAS', 'FERIAS_PJ', 'ATESTADO'];
const PADROES = ['5x2', '6x1', '12x36', 'livre'];
const EQUIPES = ['FIXO', 'A', 'B'];
const RE_MES = /^\d{4}-(0[1-9]|1[0-2])$/;
const RE_DATA = /^\d{4}-\d{2}-\d{2}$/;
const RE_HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
const RE_COR = /^#[0-9a-fA-F]{6}$/;
const RE_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Colunas públicas do colaborador (nunca expõe senha_hash).
// mesa_id não entra mais aqui: o vínculo é N:N (colaborador_mesas), anexado como mesa_ids por comMesas().
const COLS_COLAB =
  'id, nome, email, telefone, alias, torre_id, turno_id, turno_fds_id, fds_participa, sobreaviso_torre_id, contrato_id, ativo, ' +
  'na_escala, ordem_escala, admin, equipe, mes_inicio, mes_inicio_escala, sobreaviso_mes_inicio, mes_fim, sobreaviso_mes_fim, ' +
  'criado_em';
// O que quem não é admin recebe da lista de colaboradores (o necessário para a escala).
const COLS_ESCALA =
  'id, nome, torre_id, turno_id, turno_fds_id, fds_participa, sobreaviso_torre_id, contrato_id, ativo, na_escala, ' +
  'ordem_escala, equipe, mes_inicio, mes_inicio_escala, sobreaviso_mes_inicio, mes_fim, sobreaviso_mes_fim';

// Mesas (tags) de cada colaborador, anexadas como mesa_ids: number[] a cada linha.
async function comMesas(linhas) {
  if (!linhas.length) return linhas;
  const vinculos = await q(
    `SELECT colaborador_id, mesa_id FROM colaborador_mesas WHERE colaborador_id IN (${linhas.map(() => '?').join(',')})`,
    linhas.map((l) => l.id)
  );
  const porColab = new Map();
  for (const v of vinculos) {
    if (!porColab.has(v.colaborador_id)) porColab.set(v.colaborador_id, []);
    porColab.get(v.colaborador_id).push(v.mesa_id);
  }
  return linhas.map((l) => ({ ...l, mesa_ids: porColab.get(l.id) || [] }));
}

// Substitui as mesas do colaborador pelo conjunto informado (tudo ou nada).
async function definirMesasDoColaborador(colaboradorId, mesaIds) {
  await exec('DELETE FROM colaborador_mesas WHERE colaborador_id = ?', [colaboradorId]);
  for (const mesaId of mesaIds) {
    await exec('INSERT INTO colaborador_mesas (colaborador_id, mesa_id) VALUES (?, ?)', [colaboradorId, mesaId]);
  }
}

// Colaborador aparece na escala entre o Mês início na escala e o Mês fim. Com Mês fim, aparece até ele
// mesmo desativado; sem Mês fim, só enquanto estiver ativo.
const ativoNoMes = (c, mes) =>
  (!c.mes_inicio_escala || c.mes_inicio_escala <= mes) && (c.mes_fim ? mes <= c.mes_fim : !!c.ativo);

// Mês a partir do qual o colaborador entra no sobreaviso: o próprio, ou o mês início da escala; '' = sem restrição.
const inicioSobreaviso = (c) => c.sobreaviso_mes_inicio || c.mes_inicio || '';
// Último mês no sobreaviso: o menor entre o Fim sobreaviso e o Mês fim; '' = sem fim.
const fimSobreaviso = (c) => [c.sobreaviso_mes_fim, c.mes_fim].filter(Boolean).sort()[0] || '';
// Primeiro dia do mês corrente: meses anteriores ficam preservados quando o cadastro muda.
const inicioMesCorrente = () => `${new Date().toISOString().slice(0, 7)}-01`;

function diasDoMes(mes) {
  if (!RE_MES.test(mes || '')) throw new HttpError(400, 'Mês inválido (use YYYY-MM).');
  const [a, m] = mes.split('-').map(Number);
  const total = new Date(Date.UTC(a, m, 0)).getUTCDate();
  return Array.from({ length: total }, (_, i) => `${mes}-${String(i + 1).padStart(2, '0')}`);
}

function texto(v, max = 200) {
  return String(v ?? '').trim().slice(0, max);
}

function idOuNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Identificador inválido.');
  return n;
}

async function existe(tabela, id) {
  return id === null || !!(await um(`SELECT 1 FROM ${tabela} WHERE id = ?`, [id]));
}

// Corpo JSON da requisição. Na Vercel o corpo já vem lido em req.body; localmente é lido do stream.
function lerCorpo(req) {
  if ('body' in req) {
    try {
      const b = req.body;
      if (b && typeof b === 'object' && !Buffer.isBuffer(b)) return Promise.resolve(b);
      const txt = Buffer.isBuffer(b) ? b.toString() : b;
      return Promise.resolve(txt ? JSON.parse(txt) : {});
    } catch {
      return Promise.reject(new HttpError(400, 'JSON inválido.'));
    }
  }
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1e6) reject(new HttpError(413, 'Requisição muito grande.'));
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, 'JSON inválido.'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, body, cabecalhos = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cabecalhos });
  res.end(JSON.stringify(body));
}

// ---------- Torres ----------

// Padrão de sobreaviso: horas de cada dia a partir do dia escolhido, separadas por vírgula; F = folga.
// Ex.: "12,F,5,5,5,5,5,F,12". Normalizado para esse formato.
function validarPadraoSobreaviso(v) {
  const txt = texto(v, 300);
  if (!txt) return '';
  const tokens = txt
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map((t) => {
      const u = t.toUpperCase();
      if (u === 'F' || u === 'FOLGA' || u === '-') return 'F';
      const h = Number(u.replace(/H$/, ''));
      if (!(h > 0 && h <= 24)) {
        throw new HttpError(400, `Padrão de sobreaviso inválido em "${t}". Use horas (ex.: 5 ou 7.5) ou F para folga, separados por vírgula.`);
      }
      return String(Math.round(h * 2) / 2);
    });
  if (tokens.length > 62) throw new HttpError(400, 'O padrão de sobreaviso pode ter no máximo 62 dias.');
  return tokens.join(',');
}

function validarTorre(b) {
  const soSobreaviso = b.so_sobreaviso ? 1 : 0;
  const t = {
    codigo: texto(b.codigo, 10).toUpperCase(),
    nome: texto(b.nome, 80),
    cor: RE_COR.test(b.cor || '') ? b.cor : '#64748b',
    // Sobreaviso avulso (criado no bloco Sobreaviso) sempre tem sobreaviso.
    permite_sobreaviso: soSobreaviso || b.permite_sobreaviso ? 1 : 0,
    so_sobreaviso: soSobreaviso,
    sobreaviso_visivel: b.sobreaviso_visivel === undefined || b.sobreaviso_visivel ? 1 : 0,
    ordem: Number.isInteger(Number(b.ordem)) && b.ordem !== '' && b.ordem !== undefined ? Number(b.ordem) : 99,
    padrao_sobreaviso: validarPadraoSobreaviso(b.padrao_sobreaviso),
    sobreaviso_inicio: texto(b.sobreaviso_inicio, 5),
    sobreaviso_fim: texto(b.sobreaviso_fim, 5),
    ativo: b.ativo === undefined || b.ativo ? 1 : 0,
  };
  if (!t.codigo) throw new HttpError(400, soSobreaviso ? 'Informe o código do sobreaviso.' : 'Informe o código da torre.');
  const horario = [t.sobreaviso_inicio, t.sobreaviso_fim];
  if (horario.some(Boolean) && !horario.every((h) => RE_HORA.test(h))) {
    throw new HttpError(400, 'Informe início e fim do horário de sobreaviso (HH:MM), ou deixe os dois vazios.');
  }
  return t;
}

const torres = {
  listar: () => q('SELECT * FROM torres ORDER BY ordem, codigo'),
  async criar(b) {
    const t = validarTorre(b);
    return um(
      `INSERT INTO torres (codigo, nome, cor, permite_sobreaviso, sobreaviso_visivel, ordem, padrao_sobreaviso,
         sobreaviso_inicio, sobreaviso_fim, ativo, so_sobreaviso)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      [
        t.codigo, t.nome, t.cor, t.permite_sobreaviso, t.sobreaviso_visivel, t.ordem, t.padrao_sobreaviso,
        t.sobreaviso_inicio, t.sobreaviso_fim, t.ativo, t.so_sobreaviso,
      ]
    );
  },
  async atualizar(id, b) {
    return transacao(async () => {
      // Campos não enviados mantêm o valor atual (ex.: o formulário de Torres não envia o horário do sobreaviso).
      const atual = await um('SELECT * FROM torres WHERE id = ?', [id]);
      if (!atual) throw new HttpError(404, 'Torre não encontrada.');
      const enviados = Object.fromEntries(Object.entries(b).filter(([, v]) => v !== undefined));
      const t = validarTorre({ ...atual, ...enviados });
      const r = await um(
        `UPDATE torres SET codigo = ?, nome = ?, cor = ?, permite_sobreaviso = ?, sobreaviso_visivel = ?, ordem = ?,
         padrao_sobreaviso = ?, sobreaviso_inicio = ?, sobreaviso_fim = ?, ativo = ?, so_sobreaviso = ? WHERE id = ? RETURNING *`,
        [
          t.codigo, t.nome, t.cor, t.permite_sobreaviso, t.sobreaviso_visivel, t.ordem, t.padrao_sobreaviso,
          t.sobreaviso_inicio, t.sobreaviso_fim, t.ativo, t.so_sobreaviso, id,
        ]
      );
      if (!r) throw new HttpError(404, 'Torre não encontrada.');
      if (!t.permite_sobreaviso) {
        await exec('UPDATE colaboradores SET sobreaviso_torre_id = NULL WHERE sobreaviso_torre_id = ?', [id]);
        await exec('DELETE FROM sobreaviso WHERE torre_id = ?', [id]);
      }
      return r;
    });
  },
  async excluir(id) {
    // Exclui mesmo em uso: zera a torre em quem estiver com ela atrelada (campo fica em branco até associar
    // outra); sobreaviso.torre_id é ON DELETE CASCADE, então as linhas de sobreaviso dessa torre somem junto.
    return transacao(async () => {
      await exec('UPDATE colaboradores SET torre_id = NULL WHERE torre_id = ?', [id]);
      await exec('UPDATE colaboradores SET sobreaviso_torre_id = NULL WHERE sobreaviso_torre_id = ?', [id]);
      if (!(await exec('DELETE FROM torres WHERE id = ?', [id]))) throw new HttpError(404, 'Torre não encontrada.');
    });
  },
};

// ---------- Turnos ----------

function validarTurno(b) {
  const t = {
    codigo: texto(b.codigo, 10).toUpperCase(),
    nome: texto(b.nome, 80),
    inicio: texto(b.inicio, 5),
    fim: texto(b.fim, 5),
    cor: RE_COR.test(b.cor || '') ? b.cor : '#64748b',
    padrao: PADROES.includes(b.padrao) ? b.padrao : '5x2',
    ativo: b.ativo === undefined || b.ativo ? 1 : 0,
    ordem: Number.isInteger(Number(b.ordem)) && b.ordem !== '' && b.ordem !== undefined ? Number(b.ordem) : 99,
  };
  if (!t.codigo) throw new HttpError(400, 'Informe o código do turno.');
  if (!RE_HORA.test(t.inicio) || !RE_HORA.test(t.fim)) throw new HttpError(400, 'Horários devem estar no formato HH:MM.');
  return t;
}

const turnos = {
  listar: () => q('SELECT * FROM turnos ORDER BY ordem, inicio, codigo'),
  async criar(b) {
    const t = validarTurno(b);
    return um(
      'INSERT INTO turnos (codigo, nome, inicio, fim, cor, padrao, ativo, ordem) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *',
      [t.codigo, t.nome, t.inicio, t.fim, t.cor, t.padrao, t.ativo, t.ordem]
    );
  },
  async atualizar(id, b) {
    const t = validarTurno(b);
    const r = await um(
      'UPDATE turnos SET codigo = ?, nome = ?, inicio = ?, fim = ?, cor = ?, padrao = ?, ativo = ?, ordem = ? WHERE id = ? RETURNING *',
      [t.codigo, t.nome, t.inicio, t.fim, t.cor, t.padrao, t.ativo, t.ordem, id]
    );
    if (!r) throw new HttpError(404, 'Turno não encontrado.');
    return r;
  },
  async excluir(id) {
    // Exclui mesmo em uso: zera o turno em quem estiver com ele atrelado (campo fica em branco, igual a
    // nunca ter sido definido) em vez de bloquear. Único caso que não dá pra deixar em branco é o grupo da
    // Escala Extraordinária (turno_id lá é obrigatório): esse grupo é removido junto (cascade já apaga os
    // colaboradores do grupo; as células com dias já lançados nesse turno viram texto vazio, como as demais).
    return transacao(async () => {
      await exec('UPDATE colaboradores SET turno_id = NULL WHERE turno_id = ?', [id]);
      await exec('UPDATE colaboradores SET turno_fds_id = NULL WHERE turno_fds_id = ?', [id]);
      await exec('UPDATE escala SET turno_id = NULL WHERE turno_id = ?', [id]);
      await exec('UPDATE escala_extra_celulas SET turno_id = NULL WHERE turno_id = ?', [id]);
      await exec('UPDATE banco_horas SET escala_turno_id_antes = NULL WHERE escala_turno_id_antes = ?', [id]);
      await exec('DELETE FROM escala_extra_turnos WHERE turno_id = ?', [id]);
      if (!(await exec('DELETE FROM turnos WHERE id = ?', [id]))) throw new HttpError(404, 'Turno não encontrado.');
    });
  },
};

// ---------- Mesas e Contratos ----------
// Cadastros simples (código, nome, cor, ordem, ativo) usados como tag opcional do colaborador.

function cadastroSimples({ tabela, coluna, rotulo, artigo }) {
  const validar = (b) => {
    const x = {
      codigo: texto(b.codigo, 20).toUpperCase(),
      nome: texto(b.nome, 80),
      cor: RE_COR.test(b.cor || '') ? b.cor : '#64748b',
      ordem: Number.isInteger(Number(b.ordem)) && b.ordem !== '' && b.ordem !== undefined ? Number(b.ordem) : 99,
      ativo: b.ativo === undefined || b.ativo ? 1 : 0,
    };
    if (!x.codigo) throw new HttpError(400, `Informe o código d${artigo} ${rotulo}.`);
    return x;
  };
  const naoEncontrado = () => new HttpError(404, `${rotulo[0].toUpperCase()}${rotulo.slice(1)} não encontrad${artigo}.`);
  return {
    listar: () => q(`SELECT * FROM ${tabela} ORDER BY ordem, codigo`),
    async criar(b) {
      const x = validar(b);
      return um(`INSERT INTO ${tabela} (codigo, nome, cor, ordem, ativo) VALUES (?, ?, ?, ?, ?) RETURNING *`, [
        x.codigo, x.nome, x.cor, x.ordem, x.ativo,
      ]);
    },
    async atualizar(id, b) {
      const x = validar(b);
      const r = await um(`UPDATE ${tabela} SET codigo = ?, nome = ?, cor = ?, ordem = ?, ativo = ? WHERE id = ? RETURNING *`, [
        x.codigo, x.nome, x.cor, x.ordem, x.ativo, id,
      ]);
      if (!r) throw naoEncontrado();
      return r;
    },
    async excluir(id) {
      // Exclui mesmo em uso: zera a tag em quem estiver com ela atrelada (campo fica em branco até associar
      // outra). Mesa é N:N (colaborador_mesas, ON DELETE CASCADE) — a linha da tag some sozinha.
      return transacao(async () => {
        await exec(`UPDATE colaboradores SET ${coluna} = NULL WHERE ${coluna} = ?`, [id]);
        if (!(await exec(`DELETE FROM ${tabela} WHERE id = ?`, [id]))) throw naoEncontrado();
      });
    },
  };
}

const mesas = cadastroSimples({
  tabela: 'mesas',
  coluna: 'mesa_id',
  rotulo: 'mesa',
  artigo: 'a',
});
const contratos = cadastroSimples({ tabela: 'contratos', coluna: 'contrato_id', rotulo: 'contrato', artigo: 'o' });

// ---------- Colaboradores ----------

// Deduplica e valida um array de ids de mesa (tags). Vazio/ausente = nenhuma mesa.
async function idsMesasValidas(v) {
  const ids = [...new Set((Array.isArray(v) ? v : []).map((x) => idOuNull(x)).filter((x) => x !== null))];
  for (const id of ids) if (!(await existe('mesas', id))) throw new HttpError(400, 'Mesa inválida.');
  return ids;
}

async function validarColaborador(b) {
  const c = {
    nome: texto(b.nome, 120),
    email: texto(b.email, 120).toLowerCase(),
    telefone: texto(b.telefone, 30),
    alias: texto(b.alias, 30),
    torre_id: idOuNull(b.torre_id),
    turno_id: idOuNull(b.turno_id),
    // Turno de fim de semana: um turno, vazio (usa o normal) ou 'NP' (não participa dos fins de semana).
    turno_fds_id: b.turno_fds_id === 'NP' ? null : idOuNull(b.turno_fds_id),
    fds_participa: b.turno_fds_id === 'NP' ? 0 : 1,
    sobreaviso_torre_id: idOuNull(b.sobreaviso_torre_id),
    mesa_ids: await idsMesasValidas(b.mesa_ids),
    contrato_id: idOuNull(b.contrato_id),
    ativo: b.ativo === undefined || b.ativo ? 1 : 0,
    na_escala: b.na_escala === undefined || b.na_escala ? 1 : 0,
    equipe: EQUIPES.includes(b.equipe) ? b.equipe : 'FIXO',
    mes_inicio: texto(b.mes_inicio, 7),
    mes_inicio_escala: texto(b.mes_inicio_escala, 7),
    sobreaviso_mes_inicio: texto(b.sobreaviso_mes_inicio, 7),
    mes_fim: texto(b.mes_fim, 7),
    sobreaviso_mes_fim: texto(b.sobreaviso_mes_fim, 7),
  };
  if (!c.nome) throw new HttpError(400, 'Informe o nome.');
  if (c.email && !RE_EMAIL.test(c.email)) throw new HttpError(400, 'E-mail inválido.');
  if (c.mes_inicio && !RE_MES.test(c.mes_inicio)) throw new HttpError(400, 'Mês de início inválido (use AAAA-MM).');
  if (c.mes_inicio_escala && !RE_MES.test(c.mes_inicio_escala)) {
    throw new HttpError(400, 'Mês de início na escala inválido (use AAAA-MM).');
  }
  if (c.mes_fim && !RE_MES.test(c.mes_fim)) throw new HttpError(400, 'Mês fim inválido (use AAAA-MM).');
  if (c.mes_fim && c.mes_inicio_escala && c.mes_fim < c.mes_inicio_escala) {
    throw new HttpError(400, 'Mês fim não pode ser antes do Mês início na escala.');
  }
  if (c.sobreaviso_mes_inicio && !RE_MES.test(c.sobreaviso_mes_inicio)) {
    throw new HttpError(400, 'Início do sobreaviso inválido (use AAAA-MM).');
  }
  if (c.sobreaviso_mes_fim && !RE_MES.test(c.sobreaviso_mes_fim)) throw new HttpError(400, 'Fim do sobreaviso inválido (use AAAA-MM).');
  if (c.sobreaviso_mes_fim && inicioSobreaviso(c) && c.sobreaviso_mes_fim < inicioSobreaviso(c)) {
    throw new HttpError(400, 'Fim do sobreaviso não pode ser antes do início do sobreaviso.');
  }
  // Null é um estado válido (torre/turno excluído deixa o colaborador assim até associar outro); só valida
  // quando vier preenchido, pra não travar a edição de quem ficou sem torre/turno.
  if (c.torre_id && !(await existe('torres', c.torre_id))) throw new HttpError(400, 'Torre inválida.');
  if (c.turno_id && !(await existe('turnos', c.turno_id))) throw new HttpError(400, 'Turno inválido.');
  if (!(await existe('turnos', c.turno_fds_id))) throw new HttpError(400, 'Turno de fim de semana inválido.');
  if (!(await existe('contratos', c.contrato_id))) throw new HttpError(400, 'Contrato inválido.');
  if (c.sobreaviso_torre_id) {
    const t = await um('SELECT permite_sobreaviso FROM torres WHERE id = ?', [c.sobreaviso_torre_id]);
    if (!t || !t.permite_sobreaviso) throw new HttpError(400, 'A torre de sobreaviso escolhida não aceita sobreaviso.');
  }
  return c;
}

const colaboradores = {
  listar: async () => comMesas(await q(`SELECT ${COLS_COLAB} FROM colaboradores ORDER BY lower(nome)`)),
  async criar(b) {
    const c = await validarColaborador(b);
    return transacao(async () => {
      const r = await um(
        `INSERT INTO colaboradores
           (nome, email, telefone, alias, torre_id, turno_id, turno_fds_id, fds_participa, sobreaviso_torre_id, contrato_id, ativo,
            na_escala, equipe, mes_inicio, mes_inicio_escala, sobreaviso_mes_inicio, mes_fim, sobreaviso_mes_fim)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${COLS_COLAB}`,
        [
          c.nome, c.email, c.telefone, c.alias, c.torre_id, c.turno_id, c.turno_fds_id, c.fds_participa, c.sobreaviso_torre_id,
          c.contrato_id,
          c.ativo, c.na_escala, c.equipe, c.mes_inicio, c.mes_inicio_escala, c.sobreaviso_mes_inicio, c.mes_fim, c.sobreaviso_mes_fim,
        ]
      );
      await definirMesasDoColaborador(r.id, c.mesa_ids);
      return { ...r, mesa_ids: c.mesa_ids };
    });
  },
  async atualizar(id, b) {
    const c = await validarColaborador(b);
    return transacao(async () => {
      const antes = await um('SELECT sobreaviso_torre_id FROM colaboradores WHERE id = ?', [id]);
      if (!antes) throw new HttpError(404, 'Colaborador não encontrado.');
      const r = await um(
        `UPDATE colaboradores SET nome = ?, email = ?, telefone = ?, alias = ?, torre_id = ?, turno_id = ?, turno_fds_id = ?, fds_participa = ?,
         sobreaviso_torre_id = ?, contrato_id = ?, ativo = ?, na_escala = ?, equipe = ?, mes_inicio = ?, mes_inicio_escala = ?,
         sobreaviso_mes_inicio = ?, mes_fim = ?, sobreaviso_mes_fim = ? WHERE id = ? RETURNING ${COLS_COLAB}`,
        [
          c.nome, c.email, c.telefone, c.alias, c.torre_id, c.turno_id, c.turno_fds_id, c.fds_participa, c.sobreaviso_torre_id,
          c.contrato_id, c.ativo, c.na_escala, c.equipe, c.mes_inicio, c.mes_inicio_escala, c.sobreaviso_mes_inicio, c.mes_fim,
          c.sobreaviso_mes_fim, id,
        ]
      );
      await definirMesasDoColaborador(id, c.mesa_ids);
      // Saiu do sobreaviso daquela torre: libera os dias dele lá a partir do mês corrente. Meses anteriores
      // ficam como foram lançados (cada mês é preservado).
      if (antes.sobreaviso_torre_id && antes.sobreaviso_torre_id !== c.sobreaviso_torre_id) {
        await exec('DELETE FROM sobreaviso WHERE colaborador_id = ? AND torre_id = ? AND data >= ?', [
          id,
          antes.sobreaviso_torre_id,
          inicioMesCorrente(),
        ]);
      }
      return { ...r, mesa_ids: c.mesa_ids };
    });
  },
  async excluir(id) {
    if (!(await exec('DELETE FROM colaboradores WHERE id = ?', [id]))) throw new HttpError(404, 'Colaborador não encontrado.');
  },
};

// Aplica os mesmos campos (só as tags e o status) a vários colaboradores, tudo ou nada.
const CAMPOS_LOTE = ['torre_id', 'turno_id', 'turno_fds_id', 'sobreaviso_torre_id', 'mesa_ids', 'contrato_id', 'ativo', 'na_escala', 'equipe'];
const CAMPOS_LINHA = [
  'nome', 'email', 'telefone', 'alias', 'mes_inicio', 'mes_inicio_escala', 'sobreaviso_mes_inicio', 'mes_fim', 'sobreaviso_mes_fim',
  ...CAMPOS_LOTE,
];

function idsDoLote(b) {
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map((v) => idOuNull(v)).filter(Boolean))] : [];
  if (!ids.length) throw new HttpError(400, 'Selecione ao menos um colaborador.');
  return ids;
}

async function aplicarEmColaborador(id, campos) {
  const linha = await um(`SELECT ${COLS_COLAB} FROM colaboradores WHERE id = ?`, [id]);
  if (!linha) throw new HttpError(404, `Colaborador ${id} não encontrado.`);
  const [atual] = await comMesas([linha]);
  try {
    // "Não participa" é enviado como turno_fds_id = 'NP'; o atual precisa ir no mesmo formato para não se perder.
    const base = atual.fds_participa === 0 ? { ...atual, turno_fds_id: 'NP' } : atual;
    await colaboradores.atualizar(id, { ...base, ...campos });
  } catch (e) {
    if (e.status) e.message = `${atual.nome}: ${e.message}`;
    throw e;
  }
}

const filtrarCampos = (obj, permitidos) =>
  Object.fromEntries(Object.entries(obj || {}).filter(([k]) => permitidos.includes(k)));

async function editarColaboradoresEmLote(b) {
  // Modo tabela: cada linha traz seus próprios valores.
  if (Array.isArray(b.linhas)) {
    if (!b.linhas.length) throw new HttpError(400, 'Nenhuma alteração para salvar.');
    await transacao(async () => {
      for (const l of b.linhas) await aplicarEmColaborador(idOuNull(l.id), filtrarCampos(l, CAMPOS_LINHA));
    });
    return { alterados: b.linhas.length };
  }
  const ids = idsDoLote(b);
  const campos = filtrarCampos(b.campos, CAMPOS_LOTE);
  if (!Object.keys(campos).length) throw new HttpError(400, 'Escolha ao menos um campo para alterar.');
  await transacao(async () => {
    for (const id of ids) await aplicarEmColaborador(id, campos);
  });
  return { alterados: ids.length };
}

async function excluirColaboradoresEmLote(b) {
  const ids = idsDoLote(b);
  await exec('DELETE FROM colaboradores WHERE id = ANY(?::int[])', [ids]);
  return { excluidos: ids.length };
}

// ---------- Escala ----------

async function obterEscala(mes) {
  const dias = diasDoMes(mes);
  const ini = dias[0];
  const fim = dias[dias.length - 1];
  const [celulas, sobreaviso, compensacoes] = await Promise.all([
    q('SELECT colaborador_id, data, tipo, turno_id FROM escala WHERE data BETWEEN ? AND ?', [ini, fim]),
    q('SELECT torre_id, data, colaborador_id, horas, tipo FROM sobreaviso WHERE data BETWEEN ? AND ?', [ini, fim]),
    // Compensações parciais (meio quadrado roxo): só dia, horas e entrada/saída — sem saldo nem observação.
    q(
      `SELECT colaborador_id, data, -horas AS horas, momento FROM banco_horas
       WHERE tipo = 'FOLGA_PARCIAL' AND data BETWEEN ? AND ?`,
      [ini, fim]
    ),
  ]);
  return { mes, dias, celulas, sobreaviso, compensacoes };
}

const MSG_FOLGA_BANCO_FIXA =
  'Folga de banco é fixa — para mudar esse dia, exclua o agendamento no painel de Banco de Horas.';

// Edição manual da escala (clique, pincel, "Repetir padrão"). A folga de banco (FOLGA_BANCO) é FIXA: nunca é
// sobrescrita nem apagada por aqui — a trava está no próprio SQL (vale para qualquer tela/requisição).
// "pularFolgaBanco": no lote, só ignora esse dia; no clique avulso, recusa com 409.
// Devolve a célula gravada, null (célula limpa) ou { preservada: true } quando o dia é folga de banco.
async function definirCelula(b, { pularFolgaBanco = false } = {}) {
  const colaboradorId = idOuNull(b.colaborador_id);
  const data = texto(b.data, 10);
  if (!colaboradorId || !(await existe('colaboradores', colaboradorId))) throw new HttpError(400, 'Colaborador inválido.');
  if (!RE_DATA.test(data)) throw new HttpError(400, 'Data inválida.');

  const preservada = () => {
    if (pularFolgaBanco) return { preservada: true };
    throw new HttpError(409, MSG_FOLGA_BANCO_FIXA);
  };

  if (!b.tipo) {
    const apagada = await um(
      `DELETE FROM escala WHERE colaborador_id = ? AND data = ? AND tipo <> 'FOLGA_BANCO' RETURNING tipo`,
      [colaboradorId, data]
    );
    if (!apagada && (await um(`SELECT 1 FROM escala WHERE colaborador_id = ? AND data = ? AND tipo = 'FOLGA_BANCO'`, [colaboradorId, data]))) {
      return preservada();
    }
    return null;
  }
  if (!TIPOS.includes(b.tipo)) throw new HttpError(400, 'Tipo inválido.');
  // Folga de banco só nasce no painel de Banco de Horas (agendarFolgaBanco).
  if (b.tipo === 'FOLGA_BANCO') throw new HttpError(400, 'Folga de banco só pode ser agendada pelo painel de Banco de Horas.');
  const turnoId = b.tipo === 'TURNO' ? idOuNull(b.turno_id) : null;
  if (b.tipo === 'TURNO' && (!turnoId || !(await existe('turnos', turnoId)))) throw new HttpError(400, 'Turno inválido.');

  const gravada = await um(
    `INSERT INTO escala (colaborador_id, data, tipo, turno_id) VALUES (?, ?, ?, ?)
     ON CONFLICT (colaborador_id, data) DO UPDATE SET tipo = excluded.tipo, turno_id = excluded.turno_id
     WHERE escala.tipo <> 'FOLGA_BANCO'
     RETURNING colaborador_id`,
    [colaboradorId, data, b.tipo, turnoId]
  );
  if (!gravada) return preservada();
  return { colaborador_id: colaboradorId, data, tipo: b.tipo, turno_id: turnoId };
}

// Aplica várias células da escala de uma vez (ex.: "Repetir padrão" — um ciclo de trabalho/folga num
// intervalo de dias). Tudo ou nada: se um dia for inválido, nada é gravado. Dias de folga de banco ficam
// como estão (não contam como erro) — "preservados" diz quantos.
async function aplicarLoteEscala(b) {
  const itens = Array.isArray(b.celulas) ? b.celulas : [];
  if (!itens.length) throw new HttpError(400, 'Nada para aplicar.');
  if (itens.length > 20000) throw new HttpError(400, 'Intervalo muito grande — reduza o período ou os colaboradores.');
  return transacao(async () => {
    let preservados = 0;
    for (const it of itens) {
      const r = await definirCelula(it, { pularFolgaBanco: true });
      if (r && r.preservada) preservados += 1;
    }
    return { aplicados: itens.length - preservados, preservados };
  });
}

// Horas de sobreaviso: vazio = sem horas definidas; senão entre 0,5 e 24 (em passos de meia hora).
function horasOuNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const h = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(h) || h <= 0 || h > 24) throw new HttpError(400, 'Horas de sobreaviso devem estar entre 0,5 e 24.');
  return Math.round(h * 2) / 2;
}

// Lança (ou atualiza as horas de) um colaborador no sobreaviso de uma torre/dia; remover=true apaga.
// tipo FOLGA/FERIAS marca o dia como folga/férias no sobreaviso (sem horas).
// Mais de uma pessoa pode estar de sobreaviso na mesma torre e dia.
async function definirSobreaviso(b) {
  const torreId = idOuNull(b.torre_id);
  const data = texto(b.data, 10);
  const colaboradorId = idOuNull(b.colaborador_id);
  if (!RE_DATA.test(data)) throw new HttpError(400, 'Data inválida.');
  const torre = torreId && (await um('SELECT permite_sobreaviso FROM torres WHERE id = ?', [torreId]));
  if (!torre || !torre.permite_sobreaviso) throw new HttpError(400, 'Torre não aceita sobreaviso.');
  if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');

  if (b.remover) {
    await exec('DELETE FROM sobreaviso WHERE torre_id = ? AND data = ? AND colaborador_id = ?', [torreId, data, colaboradorId]);
    return null;
  }
  const c = await um('SELECT sobreaviso_torre_id, sobreaviso_mes_inicio, mes_inicio, mes_fim, sobreaviso_mes_fim FROM colaboradores WHERE id = ?', [colaboradorId]);
  if (!c || c.sobreaviso_torre_id !== torreId) throw new HttpError(400, 'Colaborador não está habilitado para sobreaviso nesta torre.');
  if (inicioSobreaviso(c) > data.slice(0, 7)) {
    throw new HttpError(400, `Colaborador só entra no sobreaviso a partir de ${inicioSobreaviso(c).split('-').reverse().join('/')}.`);
  }
  if (fimSobreaviso(c) && data.slice(0, 7) > fimSobreaviso(c)) {
    throw new HttpError(400, `Colaborador só fica no sobreaviso até ${fimSobreaviso(c).split('-').reverse().join('/')}.`);
  }

  const tipo = ['FOLGA', 'FERIAS'].includes(b.tipo) ? b.tipo : '';
  const horas = tipo ? null : horasOuNull(b.horas);
  await exec(
    `INSERT INTO sobreaviso (torre_id, data, colaborador_id, horas, tipo) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (torre_id, data, colaborador_id) DO UPDATE SET horas = excluded.horas, tipo = excluded.tipo`,
    [torreId, data, colaboradorId, horas, tipo]
  );
  return { torre_id: torreId, data, colaborador_id: colaboradorId, horas, tipo };
}

// Aplica uma série de sobreaviso a um colaborador a partir de uma data (pode atravessar o mês).
// Dias "F" ficam marcados como folga no sobreaviso. Tudo ou nada.
async function aplicarSerieSobreaviso(b) {
  const torreId = idOuNull(b.torre_id);
  const colaboradorId = idOuNull(b.colaborador_id);
  const inicio = texto(b.inicio, 10);
  if (!RE_DATA.test(inicio)) throw new HttpError(400, 'Data inválida.');
  // Série enviada (pincel configurável) ou, sem ela, o padrão fixo da torre.
  const torre = torreId && (await um('SELECT padrao_sobreaviso FROM torres WHERE id = ?', [torreId]));
  const padrao = b.padrao ? validarPadraoSobreaviso(b.padrao) : torre?.padrao_sobreaviso;
  if (!torre || !padrao) throw new HttpError(400, 'Esta torre não tem padrão de sobreaviso.');

  const base = Date.parse(`${inicio}T00:00:00Z`);
  const aplicados = [];
  await transacao(async () => {
    for (const [i, t] of padrao.split(',').entries()) {
      const data = new Date(base + i * 86400000).toISOString().slice(0, 10);
      const corpo = { torre_id: torreId, data, colaborador_id: colaboradorId };
      await definirSobreaviso(t === 'F' ? { ...corpo, tipo: 'FOLGA' } : { ...corpo, horas: t });
      aplicados.push({ data, horas: t === 'F' ? null : Number(t), folga: t === 'F' });
    }
  });
  return { aplicados };
}

// ---------- Banco de horas ----------
// Lançamentos avulsos por colaborador: horas > 0 = crédito (hora extra), horas < 0 = débito (folga tirada do
// banco). O saldo e o equivalente em dias de folga (1 dia a cada 8h) são calculados na tela, a partir da soma.

const HORAS_POR_DIA_BANCO = 8; // 1 dia de folga, para o botão "Agendar folga"

// Sem limite de 24h: um lançamento pode ser um backlog grande (ex.: 160h de uma vez), não só um dia de trabalho.
function horasBancoOuErro(v) {
  const h = Number(String(v ?? '').replace(',', '.'));
  if (!Number.isFinite(h) || h === 0 || Math.abs(h) > 9999) {
    throw new HttpError(400, 'Informe horas diferentes de 0, em passos de meia hora.');
  }
  return Math.round(h * 2) / 2;
}

// O lançamento não pede data: é só horas (+ observação opcional). "data" fica registrada por baixo dos panos,
// com o dia em que foi lançado (o que o cliente mandar, ou hoje, no servidor, se não mandar nada).
async function validarLancamentoHoras(b) {
  const colaboradorId = idOuNull(b.colaborador_id);
  if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
  if (!(await existe('colaboradores', colaboradorId))) throw new HttpError(404, 'Colaborador não encontrado.');
  const dataEnviada = texto(b.data, 10);
  const data = RE_DATA.test(dataEnviada) ? dataEnviada : new Date().toISOString().slice(0, 10);
  return {
    colaborador_id: colaboradorId,
    data,
    horas: horasBancoOuErro(b.horas),
    observacao: texto(b.observacao, 200),
  };
}

const bancoHoras = {
  listar: () => q('SELECT * FROM banco_horas ORDER BY data DESC, id DESC'),
  async criar(b) {
    const l = await validarLancamentoHoras(b);
    return um(
      `INSERT INTO banco_horas (colaborador_id, data, horas, observacao) VALUES (?, ?, ?, ?) RETURNING *`,
      [l.colaborador_id, l.data, l.horas, l.observacao]
    );
  },
  // Excluir um lançamento "Agendar folga" (tipo FOLGA) desfaz a célula roxa (FOLGA_BANCO) da escala, se ela
  // ainda estiver lá (se o dia tiver sido repintado por outra coisa depois, não mexe) — voltando exatamente
  // ao que a célula era antes de virar FOLGA_BANCO (snapshot gravado ao agendar), não só apagando pra vazio.
  async excluir(id) {
    return transacao(async () => {
      const l = await um('DELETE FROM banco_horas WHERE id = ? RETURNING *', [id]);
      if (!l) throw new HttpError(404, 'Lançamento não encontrado.');
      if (l.tipo === 'FOLGA') {
        if (l.escala_tipo_antes) {
          await exec(
            `UPDATE escala SET tipo = ?, turno_id = ? WHERE colaborador_id = ? AND data = ? AND tipo = 'FOLGA_BANCO'`,
            [l.escala_tipo_antes, l.escala_turno_id_antes, l.colaborador_id, l.data]
          );
        } else {
          await exec(`DELETE FROM escala WHERE colaborador_id = ? AND data = ? AND tipo = 'FOLGA_BANCO'`, [l.colaborador_id, l.data]);
        }
      }
    });
  },
};

// Agenda uma folga financiada pelo banco de horas. Dia completo (padrão): desconta 1 dia (8h) fixo e marca o
// dia na escala como FOLGA_BANCO (roxa) — único jeito de criar essa célula. Parcial: desconta as horas
// informadas (menos de 1 dia) na entrada ou na saída; a célula da escala não muda (a pessoa trabalha no dia).
async function agendarFolgaBanco(b) {
  const colaboradorId = idOuNull(b.colaborador_id);
  const data = texto(b.data, 10);
  if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
  if (!RE_DATA.test(data)) throw new HttpError(400, 'Escolha o dia da folga.');
  if (!(await existe('colaboradores', colaboradorId))) throw new HttpError(404, 'Colaborador não encontrado.');
  const diaFmt = data.split('-').reverse().join('/');
  if (b.modo === 'PARCIAL') {
    const h = Number(String(b.horas ?? '').replace(',', '.'));
    if (!Number.isFinite(h) || h < 0.5 || h >= HORAS_POR_DIA_BANCO) {
      throw new HttpError(400, `Informe de 0,5h a ${String(HORAS_POR_DIA_BANCO - 0.5).replace('.', ',')}h (para ${HORAS_POR_DIA_BANCO}h, use Dia completo).`);
    }
    if (!['ENTRADA', 'SAIDA'].includes(b.momento)) throw new HttpError(400, 'Escolha se a compensação é na entrada ou na saída.');
    const horas = Math.round(h * 2) / 2;
    const quando = b.momento === 'ENTRADA' ? 'entrada' : 'saída';
    // Uma compensação parcial por dia: ou entra mais tarde, ou sai mais cedo — nunca as duas.
    const jaTem = await um(`SELECT momento FROM banco_horas WHERE colaborador_id = ? AND data = ? AND tipo = 'FOLGA_PARCIAL'`, [
      colaboradorId,
      data,
    ]);
    if (jaTem) {
      throw new HttpError(
        400,
        `Já existe compensação na ${jaTem.momento === 'ENTRADA' ? 'entrada' : 'saída'} em ${diaFmt}. ` +
          'Só é possível entrar mais tarde ou sair mais cedo, não os dois. Exclua a atual para trocar.'
      );
    }
    const observacao = texto(b.observacao, 200) || `Compensação de ${String(horas).replace('.', ',')}h na ${quando} em ${diaFmt}`;
    return um(
      `INSERT INTO banco_horas (colaborador_id, data, horas, observacao, tipo, momento)
       VALUES (?, ?, ?, ?, 'FOLGA_PARCIAL', ?) RETURNING *`,
      [colaboradorId, data, -horas, observacao, b.momento]
    );
  }
  // Dia completo padrão (8h) ou, para 12x36, dia completo de 12h — mesma célula FOLGA_BANCO, só muda o desconto.
  const jaTemFolga = await um(`SELECT id FROM banco_horas WHERE colaborador_id = ? AND data = ? AND tipo = 'FOLGA'`, [colaboradorId, data]);
  if (jaTemFolga) throw new HttpError(400, `Já existe folga de banco agendada em ${diaFmt}. Exclua a atual para trocar.`);
  const horasDia = b.modo === 'DIA12' ? 12 : HORAS_POR_DIA_BANCO;
  const observacao = texto(b.observacao, 200) || `Folga agendada para ${diaFmt}`;
  return transacao(async () => {
    // Guarda o que a célula era antes de virar FOLGA_BANCO, pra poder voltar a isso se o lançamento for excluído.
    const antes = await um('SELECT tipo, turno_id FROM escala WHERE colaborador_id = ? AND data = ?', [colaboradorId, data]);
    const lancamento = await um(
      `INSERT INTO banco_horas (colaborador_id, data, horas, observacao, tipo, escala_tipo_antes, escala_turno_id_antes)
       VALUES (?, ?, ?, ?, 'FOLGA', ?, ?) RETURNING *`,
      [colaboradorId, data, -horasDia, observacao, antes?.tipo || null, antes?.turno_id ?? null]
    );
    await exec(
      `INSERT INTO escala (colaborador_id, data, tipo, turno_id) VALUES (?, ?, 'FOLGA_BANCO', NULL)
       ON CONFLICT (colaborador_id, data) DO UPDATE SET tipo = 'FOLGA_BANCO', turno_id = NULL`,
      [colaboradorId, data]
    );
    return lancamento;
  });
}

// Saldo inicial do mês (digitado pelo admin). Vazio = remove o saldo daquele mês; aceita 0 e negativos.
async function definirSaldoInicialBanco(b) {
  const colaboradorId = idOuNull(b.colaborador_id);
  const mes = texto(b.mes, 7);
  if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
  if (!RE_MES.test(mes)) throw new HttpError(400, 'Mês inválido (use YYYY-MM).');
  if (!(await existe('colaboradores', colaboradorId))) throw new HttpError(404, 'Colaborador não encontrado.');
  const bruto = String(b.saldo_inicial ?? '').trim();
  if (!bruto) {
    await exec('DELETE FROM banco_horas_mes WHERE colaborador_id = ? AND mes = ?', [colaboradorId, mes]);
    return { colaborador_id: colaboradorId, mes, saldo_inicial: null };
  }
  const h = Number(bruto.replace(',', '.'));
  if (!Number.isFinite(h) || Math.abs(h) > 9999) throw new HttpError(400, 'Saldo inicial inválido.');
  return um(
    `INSERT INTO banco_horas_mes (colaborador_id, mes, saldo_inicial) VALUES (?, ?, ?)
     ON CONFLICT (colaborador_id, mes) DO UPDATE SET saldo_inicial = EXCLUDED.saldo_inicial RETURNING *`,
    [colaboradorId, mes, h]
  );
}

// ---------- férias PJ ----------

const MAX_DIAS_FERIAS_PJ = 60;

async function contratoEhPJ(contratoId) {
  if (!contratoId) return false;
  const c = await um('SELECT codigo FROM contratos WHERE id = ?', [contratoId]);
  return !!c && c.codigo.trim().toLowerCase() === 'pj';
}

// Todas as datas (YYYY-MM-DD) entre início e fim, inclusive (contando fins de semana).
function diasEntreDatas(inicio, fim) {
  const [ai, mi, di] = inicio.split('-').map(Number);
  const [af, mf, df] = fim.split('-').map(Number);
  const t0 = Date.UTC(ai, mi - 1, di);
  const t1 = Date.UTC(af, mf - 1, df);
  const dias = [];
  for (let t = t0; t <= t1; t += 86400000) {
    const d = new Date(t);
    dias.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`);
  }
  return dias;
}

const feriasPj = {
  listar: () => q('SELECT * FROM ferias_pj ORDER BY data_inicio DESC, id DESC'),
  // Excluir um agendamento também tira as células FERIAS_PJ da escala no intervalo (se ainda estiverem lá).
  async excluir(id) {
    return transacao(async () => {
      const f = await um('DELETE FROM ferias_pj WHERE id = ? RETURNING *', [id]);
      if (!f) throw new HttpError(404, 'Agendamento não encontrado.');
      await exec(`DELETE FROM escala WHERE colaborador_id = ? AND data BETWEEN ? AND ? AND tipo = 'FERIAS_PJ'`, [
        f.colaborador_id,
        f.data_inicio,
        f.data_fim,
      ]);
    });
  },
};

// Agenda férias (Contrato PJ) num intervalo de dias: desconta do saldo acumulado (15 dias por ano completo
// desde o Mês início) e marca cada dia do intervalo na escala como FERIAS_PJ — único jeito de criar essa
// célula. Não trava por saldo insuficiente (mesma postura do Banco de Horas: só mostra negativo).
async function agendarFeriasPj(b) {
  const colaboradorId = idOuNull(b.colaborador_id);
  const dataInicio = texto(b.data_inicio, 10);
  const dataFim = texto(b.data_fim, 10);
  if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
  if (!RE_DATA.test(dataInicio) || !RE_DATA.test(dataFim)) throw new HttpError(400, 'Escolha a data início e a data fim.');
  if (dataFim < dataInicio) throw new HttpError(400, 'Data fim não pode ser antes da data início.');
  const colaborador = await um('SELECT contrato_id FROM colaboradores WHERE id = ?', [colaboradorId]);
  if (!colaborador) throw new HttpError(404, 'Colaborador não encontrado.');
  if (!(await contratoEhPJ(colaborador.contrato_id))) {
    throw new HttpError(400, 'Só é possível agendar férias para colaboradores com Contrato PJ.');
  }
  const dias = diasEntreDatas(dataInicio, dataFim);
  if (dias.length > MAX_DIAS_FERIAS_PJ) throw new HttpError(400, `Intervalo muito longo (máximo ${MAX_DIAS_FERIAS_PJ} dias).`);
  const observacao = texto(b.observacao, 200);
  return transacao(async () => {
    const lancamento = await um(
      `INSERT INTO ferias_pj (colaborador_id, data_inicio, data_fim, dias, observacao) VALUES (?, ?, ?, ?, ?) RETURNING *`,
      [colaboradorId, dataInicio, dataFim, dias.length, observacao]
    );
    for (const data of dias) {
      await exec(
        `INSERT INTO escala (colaborador_id, data, tipo, turno_id) VALUES (?, ?, 'FERIAS_PJ', NULL)
         ON CONFLICT (colaborador_id, data) DO UPDATE SET tipo = 'FERIAS_PJ', turno_id = NULL`,
        [colaboradorId, data]
      );
    }
    return lancamento;
  });
}

async function exportarCsv(mes) {
  const [{ dias, celulas, sobreaviso }, listaTorres, listaTurnos, listaMesas, listaContratos, todos] = await Promise.all([
    obterEscala(mes),
    torres.listar(),
    turnos.listar(),
    mesas.listar(),
    contratos.listar(),
    colaboradores.listar(),
  ]);
  const mMap = new Map(listaMesas.map((m) => [m.id, m]));
  const ctMap = new Map(listaContratos.map((x) => [x.id, x]));
  const tMap = new Map(listaTorres.map((t) => [t.id, t]));
  const trMap = new Map(listaTurnos.map((t) => [t.id, t]));
  const cols = todos.filter((c) => c.na_escala && ativoNoMes(c, mes));
  const cel = new Map(celulas.map((c) => [`${c.colaborador_id}|${c.data}`, c]));
  const siglas = { FOLGA: 'F', FOLGA_BANCO: 'FB', FERIAS: 'FE', FERIAS_PJ: 'FE', ATESTADO: 'AT' };
  const esc = (v) => (/[;"\n]/.test(v) ? `"${String(v).replace(/"/g, '""')}"` : v);

  const linhas = [['Colaborador', 'Torre', 'Turno', 'Turno FDS', 'Mesa', 'Contrato', 'Sobreaviso', ...dias.map((d) => d.slice(8))]];
  for (const c of cols) {
    linhas.push([
      c.nome,
      tMap.get(c.torre_id)?.codigo || '',
      trMap.get(c.turno_id)?.codigo || '',
      c.fds_participa === 0 ? 'Não participa' : trMap.get(c.turno_fds_id)?.codigo || '',
      (c.mesa_ids || []).map((id) => mMap.get(id)?.codigo).filter(Boolean).join(', '),
      ctMap.get(c.contrato_id)?.codigo || '',
      tMap.get(c.sobreaviso_torre_id)?.codigo || '',
      ...dias.map((d) => {
        const x = cel.get(`${c.id}|${d}`);
        if (!x) return 'F'; // sem lançamento = folga
        return x.tipo === 'TURNO' ? trMap.get(x.turno_id)?.codigo || '' : siglas[x.tipo];
      }),
    ]);
  }
  // Sobreaviso: uma linha por colaborador habilitado, com as horas de cada dia e o total na coluna Sobreaviso.
  const fmtH = (h) => String(h).replace('.', ',');
  for (const t of tMap.values()) {
    if (!t.permite_sobreaviso) continue;
    const lanc = sobreaviso.filter((s) => s.torre_id === t.id);
    const habilitados = cols.filter(
      (c) => c.sobreaviso_torre_id === t.id && inicioSobreaviso(c) <= mes && (!fimSobreaviso(c) || mes <= fimSobreaviso(c))
    );
    const ids = [...new Set([...habilitados.map((c) => c.id), ...lanc.map((s) => s.colaborador_id)])];
    for (const id of ids) {
      const meus = new Map(lanc.filter((s) => s.colaborador_id === id).map((s) => [s.data, s]));
      const total = [...meus.values()].reduce((n, s) => n + (s.horas || 0), 0);
      const nome = todos.find((c) => c.id === id)?.nome || '';
      linhas.push([
        `Sobreaviso ${t.codigo} - ${nome}`,
        t.codigo,
        '',
        '',
        '',
        '',
        total ? `${fmtH(total)}h` : '',
        ...dias.map((d) => {
          const s = meus.get(d);
          if (!s) return '';
          if (s.tipo) return s.tipo === 'FOLGA' ? 'F' : 'FÉRIAS';
          return s.horas ? `${fmtH(s.horas)}h` : 'SA';
        }),
      ]);
    }
  }
  return '﻿' + linhas.map((l) => l.map(esc).join(';')).join('\r\n');
}

// ---------- Login e sessão ----------

// Colaborador da sessão (ativo); lança 401 se não houver.
async function usuarioDaSessao(req) {
  const token = auth.tokenDaRequisicao(req);
  const u =
    token &&
    (await um('SELECT id, nome, email, ativo, admin, (senha_hash IS NULL) AS senha_padrao FROM colaboradores WHERE id = ?', [
      token.id,
    ]));
  if (!u || !u.ativo) throw new HttpError(401, 'Faça login para continuar.');
  return u;
}

const sessaoPublica = (u) => ({ id: u.id, nome: u.nome, email: u.email, senhaPadrao: u.senha_padrao, admin: !!u.admin });

function exigirAdmin(usuario) {
  if (!usuario.admin) throw new HttpError(403, 'Apenas administradores podem fazer isso.');
}

// Admin: a senha do colaborador volta a ser a padrão (SENHA_PADRAO).
async function resetarSenha(usuario, id) {
  exigirAdmin(usuario);
  const c = await um('UPDATE colaboradores SET senha_hash = NULL WHERE id = ? RETURNING nome', [id]);
  if (!c) throw new HttpError(404, 'Colaborador não encontrado.');
  return { ok: true, nome: c.nome };
}

// Admin: marca/desmarca outro colaborador como admin (sem deixar o sistema sem nenhum).
async function definirAdmin(usuario, id, b) {
  exigirAdmin(usuario);
  const admin = b.admin ? 1 : 0;
  return transacao(async () => {
    if (!admin) {
      const { n } = await um('SELECT COUNT(*)::int n FROM colaboradores WHERE admin = 1 AND ativo = 1 AND id <> ?', [id]);
      if (!n) throw new HttpError(400, 'O sistema precisa de pelo menos um administrador ativo.');
    }
    const c = await um(`UPDATE colaboradores SET admin = ? WHERE id = ? RETURNING ${COLS_COLAB}`, [admin, id]);
    if (!c) throw new HttpError(404, 'Colaborador não encontrado.');
    return c;
  });
}

async function login(req, res) {
  const b = await lerCorpo(req);
  const email = texto(b.email, 120).toLowerCase();
  const senha = String(b.senha || '');
  const c =
    email && (await um(`SELECT id, nome, email, ativo, senha_hash FROM colaboradores WHERE lower(email) = ? AND email <> ''`, [email]));
  // Mesma mensagem para e-mail inexistente, inativo ou senha errada.
  if (!c || !c.ativo || !senha || !auth.senhaConfere(senha, c.senha_hash)) {
    throw new HttpError(401, 'E-mail ou senha inválidos.');
  }
  const sessao = { id: c.id, nome: c.nome, email: c.email, senhaPadrao: !c.senha_hash };
  json(res, 200, sessao, { 'Set-Cookie': auth.cookieSessao(req, auth.criarToken(c.id)) });
}

async function trocarSenha(req, usuario) {
  const b = await lerCorpo(req);
  const c = await um('SELECT senha_hash FROM colaboradores WHERE id = ?', [usuario.id]);
  if (!auth.senhaConfere(String(b.atual || ''), c.senha_hash)) throw new HttpError(400, 'Senha atual incorreta.');
  auth.validarNovaSenha(b.nova);
  await exec('UPDATE colaboradores SET senha_hash = ? WHERE id = ?', [auth.hashSenha(b.nova), usuario.id]);
  return { ok: true };
}

// ---------- Escala Extraordinária ----------
// Cadastro independente: nunca lê/escreve a tabela `escala`. É só "neste período, este
// turno tem estas pessoas" — sem grade dia-a-dia, sem torre/turno do colaborador, sem folga.

function validarPeriodoExtra(b) {
  const nome = texto(b.nome, 80);
  const data_inicio = texto(b.data_inicio, 10);
  const data_fim = texto(b.data_fim, 10);
  if (!RE_DATA.test(data_inicio) || !RE_DATA.test(data_fim)) throw new HttpError(400, 'Escolha a data início e a data fim.');
  if (data_fim < data_inicio) throw new HttpError(400, 'Data fim não pode ser antes da data início.');
  return { nome, data_inicio, data_fim };
}

const escalasExtra = {
  listar: () => q('SELECT * FROM escalas_extraordinarias ORDER BY data_inicio DESC, id DESC'),
  async obter(id) {
    const ee = await um('SELECT * FROM escalas_extraordinarias WHERE id = ?', [id]);
    if (!ee) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    const turnos = await q('SELECT id, turno_id FROM escala_extra_turnos WHERE escala_extra_id = ? ORDER BY id', [id]);
    const membros = turnos.length
      ? await q(
          `SELECT escala_extra_turno_id, colaborador_id FROM escala_extra_colaboradores
           WHERE escala_extra_turno_id IN (${turnos.map(() => '?').join(',')}) ORDER BY ordem, colaborador_id`,
          turnos.map((t) => t.id)
        )
      : [];
    const celulas = await q('SELECT colaborador_id, data, turno_id, tipo FROM escala_extra_celulas WHERE escala_extra_id = ?', [id]);
    const sobreavisoRoster = await q('SELECT colaborador_id FROM escala_extra_sobreaviso WHERE escala_extra_id = ? ORDER BY colaborador_id', [id]);
    const sobreavisoCelulas = await q('SELECT colaborador_id, data, horas FROM escala_extra_sobreaviso_celulas WHERE escala_extra_id = ?', [id]);
    return {
      ...ee,
      turnos: turnos.map((t) => ({
        id: t.id,
        turno_id: t.turno_id,
        colaborador_ids: membros.filter((m) => m.escala_extra_turno_id === t.id).map((m) => m.colaborador_id),
      })),
      celulas,
      sobreaviso: {
        colaborador_ids: sobreavisoRoster.map((r) => r.colaborador_id),
        celulas: sobreavisoCelulas,
      },
    };
  },
  async criar(b) {
    const v = validarPeriodoExtra(b);
    return um('INSERT INTO escalas_extraordinarias (nome, data_inicio, data_fim) VALUES (?, ?, ?) RETURNING *', [
      v.nome, v.data_inicio, v.data_fim,
    ]);
  },
  async atualizar(id, b) {
    const v = validarPeriodoExtra(b);
    const r = await um('UPDATE escalas_extraordinarias SET nome = ?, data_inicio = ?, data_fim = ? WHERE id = ? RETURNING *', [
      v.nome, v.data_inicio, v.data_fim, id,
    ]);
    if (!r) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    return r;
  },
  async excluir(id) {
    if (!(await exec('DELETE FROM escalas_extraordinarias WHERE id = ?', [id]))) {
      throw new HttpError(404, 'Escala extraordinária não encontrada.');
    }
  },
  async adicionarTurno(eeId, b) {
    if (!(await existe('escalas_extraordinarias', eeId))) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    const turnoId = idOuNull(b.turno_id);
    if (!turnoId || !(await existe('turnos', turnoId))) throw new HttpError(400, 'Selecione um turno válido.');
    const jaTem = await um('SELECT 1 FROM escala_extra_turnos WHERE escala_extra_id = ? AND turno_id = ?', [eeId, turnoId]);
    if (jaTem) throw new HttpError(409, 'Esse turno já foi adicionado nesta escala extraordinária.');
    return um('INSERT INTO escala_extra_turnos (escala_extra_id, turno_id) VALUES (?, ?) RETURNING *', [eeId, turnoId]);
  },
  async removerTurno(eeId, turnoGrupoId) {
    return transacao(async () => {
      const membros = await q('SELECT colaborador_id FROM escala_extra_colaboradores WHERE escala_extra_turno_id = ?', [turnoGrupoId]);
      if (
        !(await exec('DELETE FROM escala_extra_turnos WHERE id = ? AND escala_extra_id = ?', [turnoGrupoId, eeId]))
      ) {
        throw new HttpError(404, 'Grupo de turno não encontrado.');
      }
      for (const m of membros) {
        await exec('DELETE FROM escala_extra_celulas WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, m.colaborador_id]);
      }
    });
  },
  async adicionarColaborador(eeId, turnoGrupoId, b) {
    const grupo = await um('SELECT turno_id FROM escala_extra_turnos WHERE id = ? AND escala_extra_id = ?', [turnoGrupoId, eeId]);
    if (!grupo) throw new HttpError(404, 'Grupo de turno não encontrado.');
    const colaboradorId = idOuNull(b.colaborador_id);
    if (!colaboradorId || !(await existe('colaboradores', colaboradorId))) throw new HttpError(400, 'Colaborador inválido.');
    const emOutro = await um(
      `SELECT 1 FROM escala_extra_colaboradores ec JOIN escala_extra_turnos et ON et.id = ec.escala_extra_turno_id
       WHERE et.escala_extra_id = ? AND ec.colaborador_id = ?`,
      [eeId, colaboradorId]
    );
    if (emOutro) throw new HttpError(409, 'Esse colaborador já está em outro turno desta escala extraordinária.');
    const { max } = await um('SELECT COALESCE(MAX(ordem), -1) max FROM escala_extra_colaboradores WHERE escala_extra_turno_id = ?', [turnoGrupoId]);
    // Entra sem nenhuma célula (vermelho/folga em todos os dias); o admin preenche dia a dia (clique ou pincel).
    await exec('INSERT INTO escala_extra_colaboradores (escala_extra_turno_id, colaborador_id, ordem) VALUES (?, ?, ?)', [
      turnoGrupoId, colaboradorId, max + 1,
    ]);
    return { escala_extra_turno_id: turnoGrupoId, colaborador_id: colaboradorId };
  },
  // Nova ordem (arrastar e soltar) dos membros de um grupo de turno — mesmos ids de antes, em outra ordem.
  async reordenarColaboradores(eeId, turnoGrupoId, b) {
    const grupo = await um('SELECT id FROM escala_extra_turnos WHERE id = ? AND escala_extra_id = ?', [turnoGrupoId, eeId]);
    if (!grupo) throw new HttpError(404, 'Grupo de turno não encontrado.');
    const atuais = await q('SELECT colaborador_id FROM escala_extra_colaboradores WHERE escala_extra_turno_id = ?', [turnoGrupoId]);
    const ids = idsDoLote(b);
    const mesmoConjunto = ids.length === atuais.length && atuais.every((m) => ids.includes(m.colaborador_id));
    if (!mesmoConjunto) throw new HttpError(400, 'A nova ordem precisa ter exatamente os mesmos colaboradores do grupo.');
    await transacao(async () => {
      for (const [i, id] of ids.entries()) {
        await exec('UPDATE escala_extra_colaboradores SET ordem = ? WHERE escala_extra_turno_id = ? AND colaborador_id = ?', [
          i, turnoGrupoId, id,
        ]);
      }
    });
    return { ok: true };
  },
  async adicionarSobreaviso(eeId, b) {
    if (!(await existe('escalas_extraordinarias', eeId))) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    const colaboradorId = idOuNull(b.colaborador_id);
    if (!colaboradorId || !(await existe('colaboradores', colaboradorId))) throw new HttpError(400, 'Colaborador inválido.');
    const jaTem = await um('SELECT 1 FROM escala_extra_sobreaviso WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, colaboradorId]);
    if (jaTem) throw new HttpError(409, 'Esse colaborador já está no sobreaviso desta escala extraordinária.');
    await exec('INSERT INTO escala_extra_sobreaviso (escala_extra_id, colaborador_id) VALUES (?, ?)', [eeId, colaboradorId]);
    return { escala_extra_id: eeId, colaborador_id: colaboradorId };
  },
  async removerSobreaviso(eeId, colaboradorId) {
    return transacao(async () => {
      if (!(await exec('DELETE FROM escala_extra_sobreaviso WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, colaboradorId]))) {
        throw new HttpError(404, 'Colaborador não está no sobreaviso desta escala extraordinária.');
      }
      await exec('DELETE FROM escala_extra_sobreaviso_celulas WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, colaboradorId]);
    });
  },
  // Lança/remove horas de sobreaviso num dia (horas ausente/nula = apaga a célula). Sem regra de torre/mês.
  async definirCelulaSobreaviso(eeId, b) {
    const ee = await um('SELECT data_inicio, data_fim FROM escalas_extraordinarias WHERE id = ?', [eeId]);
    if (!ee) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    const colaboradorId = idOuNull(b.colaborador_id);
    const data = texto(b.data, 10);
    if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
    if (!RE_DATA.test(data) || data < ee.data_inicio || data > ee.data_fim) {
      throw new HttpError(400, 'Dia fora do período desta escala extraordinária.');
    }
    const noRoster = await um('SELECT 1 FROM escala_extra_sobreaviso WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, colaboradorId]);
    if (!noRoster) throw new HttpError(400, 'Colaborador não está no sobreaviso desta escala extraordinária.');
    const horas = horasOuNull(b.horas);
    if (!horas) {
      await exec('DELETE FROM escala_extra_sobreaviso_celulas WHERE escala_extra_id = ? AND colaborador_id = ? AND data = ?', [
        eeId, colaboradorId, data,
      ]);
      return { colaborador_id: colaboradorId, data, horas: null };
    }
    await exec(
      `INSERT INTO escala_extra_sobreaviso_celulas (escala_extra_id, colaborador_id, data, horas) VALUES (?, ?, ?, ?)
       ON CONFLICT (escala_extra_id, colaborador_id, data) DO UPDATE SET horas = excluded.horas`,
      [eeId, colaboradorId, data, horas]
    );
    return { colaborador_id: colaboradorId, data, horas };
  },
  async removerColaborador(eeId, turnoGrupoId, colaboradorId) {
    return transacao(async () => {
      const grupo = await um('SELECT id FROM escala_extra_turnos WHERE id = ? AND escala_extra_id = ?', [turnoGrupoId, eeId]);
      if (!grupo) throw new HttpError(404, 'Grupo de turno não encontrado.');
      await exec('DELETE FROM escala_extra_colaboradores WHERE escala_extra_turno_id = ? AND colaborador_id = ?', [
        turnoGrupoId, colaboradorId,
      ]);
      await exec('DELETE FROM escala_extra_celulas WHERE escala_extra_id = ? AND colaborador_id = ?', [eeId, colaboradorId]);
    });
  },
  // Define o turno de um colaborador num dia (turno_id ausente/nulo = apaga a célula, vazio/folga). Sem
  // nenhuma regra de torre/turno normal — qualquer turno cadastrado vale em qualquer dia.
  async definirCelula(eeId, b) {
    const ee = await um('SELECT data_inicio, data_fim FROM escalas_extraordinarias WHERE id = ?', [eeId]);
    if (!ee) throw new HttpError(404, 'Escala extraordinária não encontrada.');
    const colaboradorId = idOuNull(b.colaborador_id);
    const data = texto(b.data, 10);
    if (!colaboradorId) throw new HttpError(400, 'Colaborador inválido.');
    if (!RE_DATA.test(data) || data < ee.data_inicio || data > ee.data_fim) {
      throw new HttpError(400, 'Dia fora do período desta escala extraordinária.');
    }
    const noRoster = await um(
      `SELECT 1 FROM escala_extra_colaboradores ec JOIN escala_extra_turnos et ON et.id = ec.escala_extra_turno_id
       WHERE et.escala_extra_id = ? AND ec.colaborador_id = ?`,
      [eeId, colaboradorId]
    );
    if (!noRoster) throw new HttpError(400, 'Colaborador não está nesta escala extraordinária.');
    if (b.tipo === 'FERIAS' || b.tipo === 'SOBREAVISO' || b.tipo === 'FERIADO') {
      await exec(
        `INSERT INTO escala_extra_celulas (escala_extra_id, colaborador_id, data, turno_id, tipo) VALUES (?, ?, ?, NULL, ?)
         ON CONFLICT (escala_extra_id, colaborador_id, data) DO UPDATE SET turno_id = NULL, tipo = excluded.tipo`,
        [eeId, colaboradorId, data, b.tipo]
      );
      return { colaborador_id: colaboradorId, data, turno_id: null, tipo: b.tipo };
    }
    const turnoId = idOuNull(b.turno_id);
    if (!turnoId) {
      await exec('DELETE FROM escala_extra_celulas WHERE escala_extra_id = ? AND colaborador_id = ? AND data = ?', [
        eeId, colaboradorId, data,
      ]);
      return { colaborador_id: colaboradorId, data, turno_id: null };
    }
    if (!(await existe('turnos', turnoId))) throw new HttpError(400, 'Selecione um turno válido.');
    await exec(
      `INSERT INTO escala_extra_celulas (escala_extra_id, colaborador_id, data, turno_id, tipo) VALUES (?, ?, ?, ?, 'TURNO')
       ON CONFLICT (escala_extra_id, colaborador_id, data) DO UPDATE SET turno_id = excluded.turno_id, tipo = 'TURNO'`,
      [eeId, colaboradorId, data, turnoId]
    );
    return { colaborador_id: colaboradorId, data, turno_id: turnoId, tipo: 'TURNO' };
  },
};

// ---------- roteamento ----------

const crud = { torres, turnos, mesas, contratos, colaboradores, 'banco-horas': bancoHoras };

// Caminho da API. Na Vercel todas as rotas /api/* são reescritas para /api/index; o caminho original
// vem em req.url ou, se o ambiente entregar o caminho reescrito, no parâmetro "rota".
function caminho(url) {
  if (url.pathname.replace(/\/$/, '') === '/api/index') return `/api/${url.searchParams.get('rota') || ''}`;
  return url.pathname;
}

async function rotear(req, res, url) {
  const partes = caminho(url).split('/').filter(Boolean).slice(1); // remove "api"
  const [recurso, idTxt] = partes;
  const m = req.method;
  const rota = `${m} /${partes.join('/')}`;

  // Rotas públicas
  if (rota === 'POST /login') return login(req, res);
  if (rota === 'POST /logout') return json(res, 200, { ok: true }, { 'Set-Cookie': auth.cookieSessao(req, null) });

  // Daqui em diante, só com sessão válida.
  const usuario = await usuarioDaSessao(req);
  if (rota === 'GET /sessao') return json(res, 200, sessaoPublica(usuario));
  if (rota === 'POST /senha') return json(res, 200, await trocarSenha(req, usuario));

  // Lista de colaboradores: admins veem tudo (e quem ainda usa a senha padrão); os demais recebem só o que a
  // escala precisa, sem e-mail e telefone.
  if (rota === 'GET /colaboradores') {
    if (usuario.admin) {
      const linhas = await q(`SELECT ${COLS_COLAB}, (senha_hash IS NULL) AS senha_padrao FROM colaboradores ORDER BY lower(nome)`);
      return json(res, 200, await comMesas(linhas));
    }
    const linhas = await q(`SELECT ${COLS_ESCALA} FROM colaboradores ORDER BY lower(nome)`);
    return json(res, 200, await comMesas(linhas));
  }
  // Qualquer alteração em colaboradores é só para admins.
  if (recurso === 'colaboradores') exigirAdmin(usuario);
  // Banco de horas: dados sensíveis, leitura e escrita só para admins.
  if (recurso === 'banco-horas') exigirAdmin(usuario);
  // Férias PJ: idem.
  if (recurso === 'ferias-pj') exigirAdmin(usuario);
  // Escala Extraordinária: leitura é para todo mundo (aparece na Escala de Equipe); escrita só admin.
  if (recurso === 'escalas-extraordinarias' && m !== 'GET') exigirAdmin(usuario);
  if (recurso === 'colaboradores' && partes.length === 3 && m === 'POST' && partes[2] === 'resetar-senha') {
    return json(res, 200, await resetarSenha(usuario, idOuNull(idTxt)));
  }
  if (recurso === 'colaboradores' && partes.length === 3 && m === 'PUT' && partes[2] === 'admin') {
    return json(res, 200, await definirAdmin(usuario, idOuNull(idTxt), await lerCorpo(req)));
  }

  if (recurso === 'colaboradores' && idTxt === 'lote') {
    if (m === 'PUT' && partes.length === 2) return json(res, 200, await editarColaboradoresEmLote(await lerCorpo(req)));
    if (m === 'POST' && partes[2] === 'excluir') return json(res, 200, await excluirColaboradoresEmLote(await lerCorpo(req)));
  }
  // Agendar folga: único jeito de criar um lançamento tipo FOLGA + célula FOLGA_BANCO na escala.
  if (recurso === 'banco-horas' && idTxt === 'agendar-folga' && m === 'POST') {
    return json(res, 201, await agendarFolgaBanco(await lerCorpo(req)));
  }
  // Saldos iniciais mensais (antes do crud, que trataria "saldos" como id).
  if (recurso === 'banco-horas' && idTxt === 'saldos' && partes.length === 2) {
    if (m === 'GET') return json(res, 200, await q('SELECT * FROM banco_horas_mes'));
    if (m === 'PUT') return json(res, 200, await definirSaldoInicialBanco(await lerCorpo(req)));
  }
  // Férias PJ: lista, agenda (cria o lançamento + as células FERIAS_PJ na escala) e exclui.
  if (recurso === 'ferias-pj') {
    if (!idTxt && m === 'GET') return json(res, 200, await feriasPj.listar());
    if (idTxt === 'agendar' && m === 'POST') return json(res, 201, await agendarFeriasPj(await lerCorpo(req)));
    if (idTxt && idTxt !== 'agendar' && m === 'DELETE') {
      await feriasPj.excluir(idOuNull(idTxt));
      return json(res, 200, { ok: true });
    }
  }
  // Escala Extraordinária: lista/cria/edita/exclui a escala, e os turnos/colaboradores dentro dela.
  if (recurso === 'escalas-extraordinarias') {
    if (!idTxt && m === 'GET') return json(res, 200, await escalasExtra.listar());
    if (!idTxt && m === 'POST') return json(res, 201, await escalasExtra.criar(await lerCorpo(req)));
    const eeId = idOuNull(idTxt);
    if (idTxt && partes.length === 2) {
      if (m === 'GET') return json(res, 200, await escalasExtra.obter(eeId));
      if (m === 'PUT') return json(res, 200, await escalasExtra.atualizar(eeId, await lerCorpo(req)));
      if (m === 'DELETE') {
        await escalasExtra.excluir(eeId);
        return json(res, 200, { ok: true });
      }
    }
    if (partes[2] === 'turnos') {
      if (partes.length === 3 && m === 'POST') {
        return json(res, 201, await escalasExtra.adicionarTurno(eeId, await lerCorpo(req)));
      }
      const turnoGrupoId = idOuNull(partes[3]);
      if (partes.length === 4 && m === 'DELETE') {
        await escalasExtra.removerTurno(eeId, turnoGrupoId);
        return json(res, 200, { ok: true });
      }
      if (partes[4] === 'colaboradores') {
        if (partes.length === 5 && m === 'POST') {
          return json(res, 201, await escalasExtra.adicionarColaborador(eeId, turnoGrupoId, await lerCorpo(req)));
        }
        if (partes.length === 6 && m === 'DELETE') {
          await escalasExtra.removerColaborador(eeId, turnoGrupoId, idOuNull(partes[5]));
          return json(res, 200, { ok: true });
        }
      }
      if (partes[4] === 'ordem' && partes.length === 5 && m === 'PUT') {
        return json(res, 200, await escalasExtra.reordenarColaboradores(eeId, turnoGrupoId, await lerCorpo(req)));
      }
    }
    if (partes[2] === 'celula' && partes.length === 3 && m === 'PUT') {
      return json(res, 200, await escalasExtra.definirCelula(eeId, await lerCorpo(req)));
    }
    if (partes[2] === 'sobreaviso') {
      if (partes.length === 3 && m === 'POST') {
        return json(res, 201, await escalasExtra.adicionarSobreaviso(eeId, await lerCorpo(req)));
      }
      if (partes.length === 4 && m === 'DELETE') {
        await escalasExtra.removerSobreaviso(eeId, idOuNull(partes[3]));
        return json(res, 200, { ok: true });
      }
    }
    if (partes[2] === 'sobreaviso-celula' && partes.length === 3 && m === 'PUT') {
      return json(res, 200, await escalasExtra.definirCelulaSobreaviso(eeId, await lerCorpo(req)));
    }
  }

  if (crud[recurso] && partes.length <= 2) {
    const svc = crud[recurso];
    if (!idTxt) {
      if (m === 'GET') return json(res, 200, await svc.listar());
      if (m === 'POST') return json(res, 201, await svc.criar(await lerCorpo(req)));
    } else {
      const id = idOuNull(idTxt);
      if (m === 'PUT') return json(res, 200, await svc.atualizar(id, await lerCorpo(req)));
      if (m === 'DELETE') {
        await svc.excluir(id);
        return json(res, 200, { ok: true });
      }
    }
  }

  switch (rota) {
    case 'GET /escala':
      return json(res, 200, await obterEscala(url.searchParams.get('mes')));
    // Lançamentos na escala e no sobreaviso: só admins.
    case 'PUT /escala/celula':
      exigirAdmin(usuario);
      return json(res, 200, await definirCelula(await lerCorpo(req)));
    case 'PUT /escala/lote':
      exigirAdmin(usuario);
      return json(res, 200, await aplicarLoteEscala(await lerCorpo(req)));
    case 'PUT /sobreaviso':
      exigirAdmin(usuario);
      return json(res, 200, await definirSobreaviso(await lerCorpo(req)));
    // Ordem manual das linhas da escala: recebe os ids de um grupo na nova ordem (só admins).
    case 'PUT /escala/ordem': {
      exigirAdmin(usuario);
      const ids = idsDoLote(await lerCorpo(req));
      await transacao(async () => {
        for (const [i, id] of ids.entries()) await exec('UPDATE colaboradores SET ordem_escala = ? WHERE id = ?', [i + 1, id]);
      });
      return json(res, 200, { ok: true });
    }
    case 'DELETE /escala/ordem':
      exigirAdmin(usuario);
      await exec('UPDATE colaboradores SET ordem_escala = NULL WHERE ordem_escala IS NOT NULL');
      return json(res, 200, { ok: true });
    case 'POST /sobreaviso/serie':
      exigirAdmin(usuario);
      return json(res, 200, await aplicarSerieSobreaviso(await lerCorpo(req)));
    case 'GET /escala/exportar': {
      const mes = url.searchParams.get('mes');
      const csv = await exportarCsv(mes);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="escala-${mes}.csv"`,
        'Cache-Control': 'no-store',
      });
      return res.end(csv);
    }
  }
  throw new HttpError(404, 'Rota não encontrada.');
}

// Traduz erros do Postgres para mensagens ao usuário.
function erroParaResposta(e) {
  if (e.status) return [e.status, e.message];
  if (e.code === '23505') {
    return [409, /email/.test(e.constraint || '') ? 'Já existe um colaborador com esse e-mail.' : 'Já existe um registro com esse código.'];
  }
  if (e.code === '23503') return [409, 'Registro em uso por outros dados.'];
  console.error(e);
  return [500, 'Erro interno.'];
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  try {
    await preparar();
    await rotear(req, res, url);
  } catch (e) {
    const [status, erro] = erroParaResposta(e);
    if (!res.headersSent) json(res, status, { erro });
    else res.end();
  }
}

module.exports = { handler };
