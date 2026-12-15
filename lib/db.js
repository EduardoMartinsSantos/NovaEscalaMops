// Acesso ao Postgres (Neon na Vercel). As consultas usam "?" como marcador, convertido para $1, $2…
// Dentro de transacao(fn), todas as consultas usam automaticamente a mesma conexão.
const { Pool } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');

if (!process.env.DATABASE_URL) {
  throw new Error('Defina DATABASE_URL com a conexão do Postgres (veja .env.example).');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  // Poucas conexões por instância: na Vercel cada função é uma instância própria.
  max: Number(process.env.PG_POOL_MAX) || 3,
});

const contexto = new AsyncLocalStorage();
const conexao = () => contexto.getStore() || pool;

function converter(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

async function q(sql, params = []) {
  return (await conexao().query(converter(sql), params)).rows;
}

async function um(sql, params = []) {
  return (await q(sql, params))[0];
}

// Executa e devolve quantas linhas foram afetadas.
async function exec(sql, params = []) {
  return (await conexao().query(converter(sql), params)).rowCount;
}

async function transacao(fn) {
  if (contexto.getStore()) return fn(); // já está dentro de uma transação
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await contexto.run(c, fn);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

// ---------- esquema ----------
// Criado na primeira requisição de cada instância. A trava evita que duas instâncias criem ao mesmo tempo.
const ESQUEMA = `
CREATE TABLE IF NOT EXISTS torres (
  id                 SERIAL PRIMARY KEY,
  codigo             TEXT NOT NULL,
  nome               TEXT NOT NULL DEFAULT '',
  cor                TEXT NOT NULL DEFAULT '#64748b',
  permite_sobreaviso SMALLINT NOT NULL DEFAULT 0,
  ordem              INTEGER NOT NULL DEFAULT 99,
  padrao_sobreaviso  TEXT NOT NULL DEFAULT '',   -- ex.: 12,F,5,5 (horas por dia; F = folga)
  ativo              SMALLINT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS torres_codigo_unico ON torres (lower(codigo));
-- 0 = a seção de sobreaviso desta torre fica oculta na escala (os lançamentos continuam gravados).
ALTER TABLE torres ADD COLUMN IF NOT EXISTS sobreaviso_visivel SMALLINT NOT NULL DEFAULT 1;
-- Horário do sobreaviso da torre (HH:MM), exibido na tabela de sobreaviso; vazio = não definido.
ALTER TABLE torres ADD COLUMN IF NOT EXISTS sobreaviso_inicio TEXT NOT NULL DEFAULT '';
ALTER TABLE torres ADD COLUMN IF NOT EXISTS sobreaviso_fim TEXT NOT NULL DEFAULT '';
-- 1 = registro criado só para o sobreaviso (ex.: SRE, Produção): não é torre de colaborador, só gera uma seção de sobreaviso.
ALTER TABLE torres ADD COLUMN IF NOT EXISTS so_sobreaviso SMALLINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS turnos (
  id      SERIAL PRIMARY KEY,
  codigo  TEXT NOT NULL,
  nome    TEXT NOT NULL DEFAULT '',
  inicio  TEXT NOT NULL,                          -- HH:MM
  fim     TEXT NOT NULL,                          -- HH:MM (pode virar o dia)
  cor     TEXT NOT NULL DEFAULT '#64748b',
  padrao  TEXT NOT NULL DEFAULT '5x2' CHECK (padrao IN ('5x2', '6x1', '12x36', 'livre')),
  grupo   SMALLINT NOT NULL DEFAULT 1 CHECK (grupo IN (1, 2)),
  ativo   SMALLINT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS turnos_codigo_unico ON turnos (lower(codigo));
-- Ordem manual de exibição (arrastar na tela de Cadastros); mesmo padrão de mesas/contratos.
ALTER TABLE turnos ADD COLUMN IF NOT EXISTS ordem INTEGER NOT NULL DEFAULT 99;

CREATE TABLE IF NOT EXISTS colaboradores (
  id                  SERIAL PRIMARY KEY,
  nome                TEXT NOT NULL,
  email               TEXT NOT NULL DEFAULT '',
  telefone            TEXT NOT NULL DEFAULT '',
  torre_id            INTEGER REFERENCES torres(id),
  turno_id            INTEGER REFERENCES turnos(id),
  sobreaviso_torre_id INTEGER REFERENCES torres(id),
  ativo               SMALLINT NOT NULL DEFAULT 1,
  senha_hash          TEXT,                       -- NULL = ainda usa a senha padrão
  criado_em           TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Mesa: tag opcional do colaborador, com cadastro próprio.
CREATE TABLE IF NOT EXISTS mesas (
  id     SERIAL PRIMARY KEY,
  codigo TEXT NOT NULL,
  nome   TEXT NOT NULL DEFAULT '',
  cor    TEXT NOT NULL DEFAULT '#64748b',
  ordem  INTEGER NOT NULL DEFAULT 99,
  ativo  SMALLINT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS mesas_codigo_unico ON mesas (lower(codigo));
-- mesa_id (coluna antiga, um colaborador = uma mesa) não é mais usada pelo app: o vínculo agora é N:N em
-- colaborador_mesas, abaixo. Mantida no banco só para não perder o histórico (nunca mais lida nem escrita).
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS mesa_id INTEGER REFERENCES mesas(id);
-- Vínculo N:N colaborador↔mesa (tags): um colaborador pode ter várias mesas.
CREATE TABLE IF NOT EXISTS colaborador_mesas (
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  mesa_id        INTEGER NOT NULL REFERENCES mesas(id) ON DELETE CASCADE,
  PRIMARY KEY (colaborador_id, mesa_id)
);
CREATE INDEX IF NOT EXISTS colaborador_mesas_mesa ON colaborador_mesas (mesa_id);

-- Contrato: tag opcional do colaborador, com cadastro próprio (mesmo formato da mesa).
CREATE TABLE IF NOT EXISTS contratos (
  id     SERIAL PRIMARY KEY,
  codigo TEXT NOT NULL,
  nome   TEXT NOT NULL DEFAULT '',
  cor    TEXT NOT NULL DEFAULT '#64748b',
  ordem  INTEGER NOT NULL DEFAULT 99,
  ativo  SMALLINT NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX IF NOT EXISTS contratos_codigo_unico ON contratos (lower(codigo));
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS contrato_id INTEGER REFERENCES contratos(id);

-- O e-mail é o login: único quando preenchido.
CREATE UNIQUE INDEX IF NOT EXISTS colaboradores_email_unico ON colaboradores (lower(email)) WHERE email <> '';
-- Administradores: podem resetar senhas e definir outros admins.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS admin SMALLINT NOT NULL DEFAULT 0;
-- Aparece na escala (1) ou não (0). Independente de "ativo", que controla o acesso ao sistema.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS na_escala SMALLINT NOT NULL DEFAULT 1;
-- Turno de fim de semana (sábado e domingo); vazio = usa o turno normal.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS turno_fds_id INTEGER REFERENCES turnos(id);
-- 0 = não participa dos fins de semana (o pincel Trabalho lança folga no sábado e no domingo).
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS fds_participa SMALLINT NOT NULL DEFAULT 1;
-- Mês/ano (AAAA-MM): histórico/contratação do colaborador. Usado como fallback do início do sobreaviso
-- quando sobreaviso_mes_inicio está vazio; vazio = sem restrição.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS mes_inicio TEXT NOT NULL DEFAULT '';
-- Mês/ano (AAAA-MM) a partir do qual o colaborador aparece na escala; vazio = sem restrição. Separado do
-- mes_inicio porque esse também é usado pelo sobreaviso e mudar um não deve afetar o outro.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS mes_inicio_escala TEXT NOT NULL DEFAULT '';
-- Mês/ano (AAAA-MM) a partir do qual o colaborador entra no sobreaviso; vazio = usa o mes_inicio.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS sobreaviso_mes_inicio TEXT NOT NULL DEFAULT '';
-- Último mês/ano (AAAA-MM) em que o colaborador aparece na escala e no sobreaviso, mesmo depois de desativado;
-- vazio = sem fim (aparece enquanto estiver ativo).
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS mes_fim TEXT NOT NULL DEFAULT '';
-- Último mês/ano (AAAA-MM) em que o colaborador fica no sobreaviso; vazio = sem fim próprio (vale o mes_fim).
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS sobreaviso_mes_fim TEXT NOT NULL DEFAULT '';
-- Ordem manual das linhas na escala (arrastar e soltar); vazio = ordem automática.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS ordem_escala INTEGER;
-- Equipe: FIXO (padrão), A ou B.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS equipe TEXT NOT NULL DEFAULT 'FIXO';
ALTER TABLE colaboradores DROP CONSTRAINT IF EXISTS colaboradores_equipe_check;
ALTER TABLE colaboradores ADD CONSTRAINT colaboradores_equipe_check CHECK (equipe IN ('FIXO', 'A', 'B'));
-- Alias (login/apelido externo); vazio = sem alias.
ALTER TABLE colaboradores ADD COLUMN IF NOT EXISTS alias TEXT NOT NULL DEFAULT '';

-- Uma linha por colaborador/dia. tipo TURNO usa turno_id; os demais são ausências.
-- FOLGA_BANCO = folga financiada pelo banco de horas (só criada por agendarFolgaBanco, nunca pela escala direto).
CREATE TABLE IF NOT EXISTS escala (
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  data           TEXT NOT NULL,                   -- YYYY-MM-DD
  tipo           TEXT NOT NULL CHECK (tipo IN ('TURNO', 'FOLGA', 'FOLGA_BANCO', 'FERIAS', 'FERIAS_PJ', 'ATESTADO')),
  turno_id       INTEGER REFERENCES turnos(id),
  PRIMARY KEY (colaborador_id, data)
);
CREATE INDEX IF NOT EXISTS escala_data ON escala (data);
-- Bancos criados antes de existir FOLGA_BANCO/FERIAS_PJ têm essa checagem desatualizada; refaz sempre (idempotente).
ALTER TABLE escala DROP CONSTRAINT IF EXISTS escala_tipo_check;
ALTER TABLE escala ADD CONSTRAINT escala_tipo_check CHECK (tipo IN ('TURNO', 'FOLGA', 'FOLGA_BANCO', 'FERIAS', 'FERIAS_PJ', 'ATESTADO'));

-- Sobreaviso por torre/dia/colaborador (várias pessoas podem cobrir o mesmo dia).
CREATE TABLE IF NOT EXISTS sobreaviso (
  torre_id       INTEGER NOT NULL REFERENCES torres(id) ON DELETE CASCADE,
  data           TEXT NOT NULL,
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  horas          DOUBLE PRECISION,                -- NULL = sem horas definidas
  PRIMARY KEY (torre_id, data, colaborador_id)
);
CREATE INDEX IF NOT EXISTS sobreaviso_data ON sobreaviso (data);
-- '' = de sobreaviso; 'FOLGA' / 'FERIAS' = dia marcado como folga/férias no sobreaviso (sem horas, não cobre o dia).
ALTER TABLE sobreaviso ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT '';

-- Banco de horas: lançamentos avulsos por colaborador. horas > 0 = crédito (hora extra); horas < 0 = débito
-- (dia de folga tirado do banco). A cada 8h de crédito acumulado equivalem a 1 dia de folga (calculado na tela).
CREATE TABLE IF NOT EXISTS banco_horas (
  id             SERIAL PRIMARY KEY,
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  data           TEXT NOT NULL,
  horas          DOUBLE PRECISION NOT NULL,
  observacao     TEXT NOT NULL DEFAULT '',
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS banco_horas_colab ON banco_horas (colaborador_id);
-- '' = lançamento comum; 'FOLGA' = criado pelo botão "Agendar folga" (gera também uma célula FOLGA_BANCO na
-- escala, naquele dia; excluir o lançamento desfaz a célula também).
ALTER TABLE banco_horas ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT '';
-- tipo 'FOLGA_PARCIAL' = compensação de parte do dia (a pessoa trabalha, mas entra mais tarde ou sai mais cedo):
-- momento 'ENTRADA' ou 'SAIDA'. Não muda a célula da escala; a escala só desenha meio quadrado roxo por cima.
ALTER TABLE banco_horas ADD COLUMN IF NOT EXISTS momento TEXT NOT NULL DEFAULT '';
-- Snapshot do que a célula da escala era antes de virar FOLGA_BANCO (tipo 'FOLGA' aqui), pra poder voltar
-- exatamente a isso ao excluir o lançamento, em vez de só apagar a célula (NULL = não havia nada antes).
ALTER TABLE banco_horas ADD COLUMN IF NOT EXISTS escala_tipo_antes TEXT;
ALTER TABLE banco_horas ADD COLUMN IF NOT EXISTS escala_turno_id_antes INTEGER REFERENCES turnos(id);

-- Banco de horas por mês: saldo inicial digitado pelo admin no início de cada mês (YYYY-MM). O saldo final do
-- mês é calculado na tela: saldo inicial + lançamentos/folgas com data naquele mês.
CREATE TABLE IF NOT EXISTS banco_horas_mes (
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  mes            TEXT NOT NULL,
  saldo_inicial  DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (colaborador_id, mes)
);

-- Férias agendadas dos colaboradores com Contrato PJ. Saldo é acumulado (15 dias por ano completo desde o
-- Mês início), não por mês — por isso não tem uma tabela "_mes" como o Banco de Horas.
CREATE TABLE IF NOT EXISTS ferias_pj (
  id             SERIAL PRIMARY KEY,
  colaborador_id INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  data_inicio    TEXT NOT NULL,
  data_fim       TEXT NOT NULL,
  dias           INTEGER NOT NULL,
  observacao     TEXT NOT NULL DEFAULT '',
  criado_em      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ferias_pj_colaborador ON ferias_pj (colaborador_id);

-- Escala Extraordinária: cadastro independente, não escreve nem lê a tabela escala. Grade dia-a-dia por
-- colaborador, sem nenhuma regra de torre/turno normal (qualquer turno vale em qualquer dia).
CREATE TABLE IF NOT EXISTS escalas_extraordinarias (
  id          SERIAL PRIMARY KEY,
  nome        TEXT NOT NULL DEFAULT '',
  data_inicio TEXT NOT NULL,
  data_fim    TEXT NOT NULL,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Turno como agrupador (cabeçalho de grupo), igual à Escala normal agrupada por Turno: pode ser
-- criado vazio, antes de ter qualquer colaborador.
CREATE TABLE IF NOT EXISTS escala_extra_turnos (
  id              SERIAL PRIMARY KEY,
  escala_extra_id INTEGER NOT NULL REFERENCES escalas_extraordinarias(id) ON DELETE CASCADE,
  turno_id        INTEGER NOT NULL REFERENCES turnos(id),
  UNIQUE (escala_extra_id, turno_id)
);
-- Quem foi adicionado a um grupo de turno (vira linha na grade, sob o cabeçalho daquele turno).
CREATE TABLE IF NOT EXISTS escala_extra_colaboradores (
  escala_extra_turno_id INTEGER NOT NULL REFERENCES escala_extra_turnos(id) ON DELETE CASCADE,
  colaborador_id         INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  PRIMARY KEY (escala_extra_turno_id, colaborador_id)
);
-- Ordem manual dentro do grupo (arrastar e soltar), igual ao ordem_escala da Escala normal.
ALTER TABLE escala_extra_colaboradores ADD COLUMN IF NOT EXISTS ordem INTEGER NOT NULL DEFAULT 0;
-- Uma célula por colaborador/dia; turno_id livre, NULL = vazio/folga.
CREATE TABLE IF NOT EXISTS escala_extra_celulas (
  escala_extra_id INTEGER NOT NULL REFERENCES escalas_extraordinarias(id) ON DELETE CASCADE,
  colaborador_id  INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  data            TEXT NOT NULL,
  turno_id        INTEGER REFERENCES turnos(id),
  PRIMARY KEY (escala_extra_id, colaborador_id, data)
);
-- Tipo da célula: TURNO (trabalhando no turno_id do próprio grupo), FERIAS, SOBREAVISO ou FERIADO
-- (turno_id fica NULL nos três). Ausência de linha = folga/vazio (igual já funcionava antes do tipo existir).
ALTER TABLE escala_extra_celulas ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'TURNO';
ALTER TABLE escala_extra_celulas DROP CONSTRAINT IF EXISTS escala_extra_celulas_tipo_check;
ALTER TABLE escala_extra_celulas ADD CONSTRAINT escala_extra_celulas_tipo_check CHECK (tipo IN ('TURNO', 'FERIAS', 'SOBREAVISO', 'FERIADO'));
-- Sobreaviso da Escala Extraordinária: roster + horas por dia, sem regra de torre/mês (tudo manual,
-- igual ao resto da Extraordinária). Independente dos grupos de turno.
CREATE TABLE IF NOT EXISTS escala_extra_sobreaviso (
  escala_extra_id INTEGER NOT NULL REFERENCES escalas_extraordinarias(id) ON DELETE CASCADE,
  colaborador_id  INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  PRIMARY KEY (escala_extra_id, colaborador_id)
);
CREATE TABLE IF NOT EXISTS escala_extra_sobreaviso_celulas (
  escala_extra_id INTEGER NOT NULL REFERENCES escalas_extraordinarias(id) ON DELETE CASCADE,
  colaborador_id  INTEGER NOT NULL REFERENCES colaboradores(id) ON DELETE CASCADE,
  data            TEXT NOT NULL,
  horas           DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (escala_extra_id, colaborador_id, data)
);
`;

async function criarEsquema() {
  await transacao(async () => {
    await q('SELECT pg_advisory_xact_lock(7461001)');
    const jaTinhaMesInicioEscala = !!(await um(
      `SELECT 1 FROM information_schema.columns WHERE table_name = 'colaboradores' AND column_name = 'mes_inicio_escala'`
    ));
    const jaTinhaColaboradorMesas = !!(await um(
      `SELECT 1 FROM information_schema.tables WHERE table_name = 'colaborador_mesas'`
    ));
    // Escala Extraordinária: Turno volta a ser agrupador (escala_extra_colaboradores pertence a um grupo de
    // turno, não mais direto à escala). Feature só existe em dev, sem dado real — então derruba o formato
    // anterior (roster plano, coluna escala_extra_id) antes do ESQUEMA recriar no formato novo.
    if (
      await um(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'escala_extra_colaboradores' AND column_name = 'escala_extra_id'`
      )
    ) {
      await exec('DROP TABLE IF EXISTS escala_extra_colaboradores');
    }
    await conexao().query(ESQUEMA);
    // Coluna nova (separada do mes_inicio, que agora só serve de fallback do sobreaviso): migração única.
    // Quem já estava contratado antes de outubro/2026 entra retroativo nessa data; contratações em/depois
    // ficam vazias para o admin preencher manualmente.
    if (!jaTinhaMesInicioEscala) {
      await exec(`UPDATE colaboradores SET mes_inicio_escala = '2026-10' WHERE NOT (mes_inicio >= '2026-10')`);
    }
    // Mesas pedidas pelo usuário: cria se não existirem (idempotente, para sempre).
    await exec(
      `INSERT INTO mesas (codigo, nome) VALUES ('Solar', 'Solar'), ('Tv', 'Tv'), ('Radar', 'Radar')
       ON CONFLICT (lower(codigo)) DO NOTHING`
    );
    // Migração única: o vínculo único mesa_id de cada colaborador vira a primeira tag em colaborador_mesas.
    // Só roda na primeira vez (tabela acabou de ser criada); depois disso o app só mexe em colaborador_mesas,
    // então rodar de novo poderia "ressuscitar" uma mesa que o admin já tinha removido do colaborador.
    if (!jaTinhaColaboradorMesas) {
      await exec(
        `INSERT INTO colaborador_mesas (colaborador_id, mesa_id)
         SELECT id, mesa_id FROM colaboradores WHERE mesa_id IS NOT NULL
         ON CONFLICT DO NOTHING`
      );
    }
    // Primeiro admin: enquanto não houver nenhum, o colaborador do e-mail em ADMIN_EMAIL vira admin.
    if (process.env.ADMIN_EMAIL) {
      await exec(
        `UPDATE colaboradores SET admin = 1
         WHERE lower(email) = lower(?) AND NOT EXISTS (SELECT 1 FROM colaboradores WHERE admin = 1)`,
        [process.env.ADMIN_EMAIL.trim()]
      );
    }
    if (!(await um('SELECT COUNT(*)::int n FROM torres')).n) {
      for (const t of [
        ['N1', 'Nível 1', '#2563eb', 0, 1],
        ['N2', 'Nível 2', '#7c3aed', 1, 2],
        ['N3', 'Nível 3', '#db2777', 1, 3],
      ]) {
        await exec('INSERT INTO torres (codigo, nome, cor, permite_sobreaviso, ordem) VALUES (?, ?, ?, ?, ?)', t);
      }
    }
    if (!(await um('SELECT COUNT(*)::int n FROM turnos')).n) {
      for (const t of [
        ['TC', 'Comercial', '09:00', '18:00', '#0ea5e9', '5x2'],
        ['T1', 'Manhã', '07:00', '16:00', '#f59e0b', '5x2'],
        ['T2', 'Tarde', '14:30', '23:00', '#f97316', '5x2'],
        ['T3', 'Madrugada', '22:00', '07:00', '#6366f1', '5x2'],
      ]) {
        await exec('INSERT INTO turnos (codigo, nome, inicio, fim, cor, padrao) VALUES (?, ?, ?, ?, ?, ?)', t);
      }
    }
  });
}

let pronto = null;
function preparar() {
  pronto ??= criarEsquema().catch((e) => {
    pronto = null; // tenta de novo na próxima requisição
    throw e;
  });
  return pronto;
}

module.exports = { pool, q, um, exec, transacao, preparar };
