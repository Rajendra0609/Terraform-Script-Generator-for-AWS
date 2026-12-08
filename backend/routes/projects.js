'use strict';
const router = require('express').Router();
const db = require('../db/connection');
const { handleDbError } = require('../utils/errorHandler');
const { randomUUID: uuidv4 } = require('crypto'); // built-in; replaces ESM-only 'uuid' pkg
const { stripHtml, detectSecrets } = require('../utils/sanitize');
const { authMiddleware, requireRole, optionalAuth } = require('../middleware/auth');
const { audit, attachAuditResponseHook } = require('../middleware/audit');
const { DEFAULT_AWS_REGION } = require('../config/region');
const { createNotification } = require('./notifications');

const VALID_ENVIRONMENTS = new Set(['dev', 'test', 'stage', 'staging', 'prod']);
const AWS_REGION_RE = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

router.use(attachAuditResponseHook);

// ─── BUG-019 fix: run ALTER TABLE migration once at module load time ──────────
// Previously these ALTER TABLE statements ran inside every POST /:id/resources
// transaction.  ALTER TABLE acquires an AccessExclusiveLock which blocks all
// concurrent reads and writes, causing visible latency spikes on a busy server.
// We now check information_schema once, run any missing-column migrations, and
// set a flag so the per-request handler can skip the block entirely.
const MIGRATE_COLS = [
  { col: 'variables',         type: 'JSONB',        def: "'{}'::jsonb" },
  { col: 'outputs',           type: 'JSONB',        def: "'{}'::jsonb" },
  { col: 'is_module',         type: 'BOOLEAN',      def: 'false' },
  { col: 'module_source',     type: 'VARCHAR(500)',  def: "''" },
  { col: 'lifecycle_config',  type: 'JSONB',        def: "'{}'::jsonb" },
  { col: 'position_x',        type: 'NUMERIC',      def: '0' },
  { col: 'position_y',        type: 'NUMERIC',      def: '0' },
  { col: 'annotations',       type: 'TEXT',         def: "''" },
  { col: 'security_findings', type: 'JSONB',        def: "'[]'::jsonb" },
];
let _resourcesColumnsReady = false;

// BUG-STARTUP-RACE fix: `to_regclass` is Postgres's standard way to test
// whether a relation exists — unlike querying information_schema.columns
// (which just silently returns zero rows for a table that doesn't exist
// yet), this lets us tell "table not created yet" apart from "table exists
// but query/permissions failed", so the two cases can be handled
// differently: the former is an expected, quiet, retry-later condition on a
// fresh database; the latter is a real problem worth an error log.
async function tableExists(name) {
  const { rows } = await db.query('SELECT to_regclass($1) AS reg', [name]);
  return rows[0]?.reg !== null && rows[0]?.reg !== undefined;
}

async function ensureResourceColumns() {
  if (_resourcesColumnsReady) return;
  try {
    if (!(await tableExists('resources'))) {
      // Expected on a brand-new database between server.listen() firing and
      // server.js's autoMigrate() finishing CREATE TABLE — server.js now
      // awaits autoMigrate() before calling this explicitly, and the
      // per-request call sites below retry too, so this is never fatal.
      // Quiet by design: this is not an error, just "too early".
      return;
    }
    const existing = await db.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'resources'`
    );
    const present = new Set(existing.rows.map(r => r.column_name));
    for (const { col, type, def } of MIGRATE_COLS) {
      if (!present.has(col)) {
        throw new Error(`Required resources.${col} column is missing. Run database migrations.`);
      }
    }
    _resourcesColumnsReady = true;
  } catch (err) {
    console.error('[projects] ensureResourceColumns error:', err.message);
    throw err;
  }
}

// Kick off the startup migration (fire-and-forget; errors are logged above).
// BUG-STARTUP-RACE fix: server.js's autoMigrate() also explicitly awaits and
// re-calls this once the base tables are guaranteed to exist, so this
// module-load-time call succeeding or not is no longer the only path to
// _resourcesColumnsReady becoming true.
ensureResourceColumns().catch(() => {});

// ─── M-03 fix: same pattern as ensureResourceColumns(), applied to
// project_versions ────────────────────────────────────────────────────────
// GET /:id/versions and POST /:id/versions each used to run their own
// (nearly identical) block of 6-7 `ALTER TABLE project_versions ADD COLUMN
// IF NOT EXISTS ...` statements on EVERY request — even though server.js's
// startup autoMigrate() already guarantees these columns exist, and even
// though this exact anti-pattern was already fixed once for `resources`
// a few lines above. `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` still takes
// a Postgres ACCESS EXCLUSIVE lock even when the column already exists, so
// concurrent version-history reads/writes were needlessly serializing
// against each other under load. Checked once at module load (like
// resources above); the per-request handlers now just await the readiness
// flag instead of re-running DDL.
const VERSION_MIGRATE_COLS = [
  { col: 'full_hcl',          type: 'TEXT',          def: "''" },
  { col: 'resource_count',    type: 'INT',           def: '0' },
  { col: 'cost_estimate_usd', type: 'NUMERIC(12,4)', def: null },
  { col: 'checkov_passed',    type: 'INT',           def: '0' },
  { col: 'checkov_failed',    type: 'INT',           def: '0' },
  { col: 'change_summary',    type: 'TEXT',          def: "''" },
  { col: 'saved_by',          type: 'UUID',          def: null },
];
let _versionColumnsReady = false;

async function ensureVersionColumns() {
  if (_versionColumnsReady) return;
  try {
    if (!(await tableExists('project_versions'))) {
      // See the matching check in ensureResourceColumns() above — same
      // "too early, not an error" condition on a fresh database.
      return;
    }
    const existing = await db.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'project_versions'`
    );
    const present = new Set(existing.rows.map(r => r.column_name));
    for (const { col, type, def } of VERSION_MIGRATE_COLS) {
      if (!present.has(col)) {
        throw new Error(`Required project_versions.${col} column is missing. Run database migrations.`);
      }
    }
    _versionColumnsReady = true;
  } catch (err) {
    console.error('[projects] ensureVersionColumns error:', err.message);
    throw err;
  }
}

// Kick off the startup migration (fire-and-forget; errors are logged above).
// BUG-STARTUP-RACE fix: see the matching note above ensureResourceColumns().
ensureVersionColumns().catch(() => {});


// ─── Helpers ──────────────────────────────────────────────────────────────────
/**
 * Check that the requesting user owns or is a member of the project.
 * Returns the project row, or sends 403/404 and returns null.
 *
 * Moved to ../utils/projectAccess so routes/terraform.js (POST /apply) can
 * share the exact same owner/member authorization logic.
 */
const { authoriseProject, UUID_RE } = require('../utils/projectAccess');

// ─── List projects ────────────────────────────────────────────────────────────
router.get('/', authMiddleware, async (req, res) => {
  try {
    const {
      limit  = 50,
      offset = 0,
      search = '',
      sort   = 'updated_at',
      dir    = 'desc',
      env    = '',
      region = '',
    } = req.query;

    const SAFE_SORT = { name: 'p.name', updated_at: 'p.updated_at', created_at: 'p.created_at', resource_count: 'resource_count' };
    const sortCol  = SAFE_SORT[sort] || 'p.updated_at';
    const sortDir  = dir === 'asc' ? 'ASC' : 'DESC';
    const maxLimit = Math.min(parseInt(limit, 10) || 50, 200);
    const safeOff  = Math.max(parseInt(offset, 10) || 0, 0);

    const conditions = [
      `(p.user_id = $1 OR p.id IN (SELECT project_id FROM project_members WHERE user_id = $1 AND accepted_at IS NOT NULL))`
    ];
    const params = [req.user.id];

    if (search?.trim()) {
      const safeSearch = String(search).trim().slice(0, 200);
      params.push(`%${safeSearch.toLowerCase()}%`);
      conditions.push(`(LOWER(p.name) LIKE $${params.length} OR LOWER(p.description) LIKE $${params.length})`);
    }
    if (env) {
      if (!VALID_ENVIRONMENTS.has(env)) {
        return res.status(400).json({ error: 'Invalid environment filter' });
      }
      params.push(env);
      conditions.push(`p.environment = $${params.length}`);
    }
    if (region) {
      if (!AWS_REGION_RE.test(region)) {
        return res.status(400).json({ error: 'Invalid region filter' });
      }
      params.push(region);
      conditions.push(`p.aws_region = $${params.length}`);
    }

    const where = conditions.join(' AND ');

    // Total count for pagination metadata
    const countRes = await db.query(
      `SELECT COUNT(*) FROM projects p WHERE ${where}`,
      params
    );
    const total = parseInt(countRes.rows[0].count, 10);

    params.push(maxLimit);
    params.push(safeOff);

    const result = await db.query(
      `SELECT p.*,
        (SELECT COUNT(*) FROM resources r WHERE r.project_id = p.id) AS resource_count
       FROM projects p
       WHERE ${where}
       ORDER BY ${sortCol} ${sortDir}
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    res.json({
      projects: result.rows,
      total,
      limit:  maxLimit,
      offset: safeOff,
      has_more: safeOff + result.rows.length < total,
    });
  } catch (e) { handleDbError(e, res, 'Failed to fetch projects'); }
});

// ─── Pending invitations for the current user ─────────────────────────────────
// Must be declared before GET /:id — otherwise Express matches "invitations"
// as the :id param and it 400s on the UUID check before ever reaching here.
router.get('/invitations/pending', authMiddleware, async (req, res) => {
  try {
    const result = await db.query(
      `SELECT pm.id AS membership_id, pm.role, pm.invited_at,
              p.id AS project_id, p.name AS project_name, p.description,
              u.email AS invited_by_email
         FROM project_members pm
         JOIN projects p ON p.id = pm.project_id
         LEFT JOIN users u ON u.id = pm.invited_by
        WHERE pm.user_id = $1 AND pm.accepted_at IS NULL
        ORDER BY pm.invited_at DESC`,
      [req.user.id]
    );
    res.json(result.rows);
  } catch (e) { handleDbError(e, res, 'Failed to fetch pending invitations'); }
});

// ─── Get single project with resources ───────────────────────────────────────
router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const project = await authoriseProject(req, res);
    if (!project) return;
    const resources = await db.query(
      'SELECT * FROM resources WHERE project_id = $1 ORDER BY position',
      [req.params.id]
    );
    // Ensure JSONB columns are always returned as parsed objects, not strings.
    // pg may return JSONB as a string in some driver/Postgres version combos.
    const parseJsonbRow = (row) => {
      const jsonbCols = ['config', 'variables', 'outputs', 'lifecycle_config', 'security_findings'];
      const out = { ...row };
      for (const col of jsonbCols) {
        if (typeof out[col] === 'string') {
          try { out[col] = JSON.parse(out[col]); } catch { out[col] = col.endsWith('findings') ? [] : {}; }
        }
      }
      return out;
    };
    res.json({ ...project, resources: resources.rows.map(parseJsonbRow) });
  } catch (e) { handleDbError(e, res, 'Failed to fetch project'); }
});

// ─── Create project ───────────────────────────────────────────────────────────
router.post('/', authMiddleware, requireRole('user'), audit('project.create'), async (req, res) => {
  const { name, description, aws_region, environment, backend_config } = req.body;
  if (typeof name !== 'string' || !name.trim()) return res.status(400).json({ error: 'Project name required' });
  if (name.trim().length > 255) {
    return res.status(400).json({ error: 'Project name must be at most 255 characters' });
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 10_000)) {
    return res.status(400).json({ error: 'Description must be text and at most 10,000 characters' });
  }
  const region = aws_region || DEFAULT_AWS_REGION;
  if (!AWS_REGION_RE.test(region)) {
    return res.status(400).json({ error: 'Invalid AWS region format' });
  }
  const env = environment || 'dev';
  if (!VALID_ENVIRONMENTS.has(env)) {
    return res.status(400).json({ error: 'Invalid environment. Use dev, test, stage, staging, or prod.' });
  }
  if (backend_config !== undefined && (backend_config === null || typeof backend_config !== 'object' || Array.isArray(backend_config))) {
    return res.status(400).json({ error: 'backend_config must be a JSON object' });
  }
  try {
    const safeName = name.trim().replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
    const defaultBackendConfig = {
      type: 's3',
      encrypt: true,
      ...(backend_config || {}),
      encrypt: true,
      bucket: backend_config?.bucket || `${safeName}-terraform-state`,
      key: backend_config?.key || `${safeName}/terraform.tfstate`,
      region: backend_config?.region || region,
      dynamodb_table: backend_config?.dynamodb_table || `${safeName}-terraform-locks`,
    };
    const result = await db.query(
      'INSERT INTO projects (name, description, aws_region, environment, backend_config, user_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [name.trim(), description || '', region, env, JSON.stringify(defaultBackendConfig), req.user.id]
    );
    res.status(201).json(result.rows[0]);
  } catch (e) { handleDbError(e, res, 'Failed to create project'); }
});

// ─── Update project ───────────────────────────────────────────────────────────
router.put('/:id', authMiddleware, audit('project.update'), async (req, res) => {
  const project = await authoriseProject(req, res, ['editor', 'deployer', 'admin']);
  if (!project) return;
  const { name, description, aws_region, environment, backend_config, expected_revision } = req.body;
  // BE-07 fix: validate required fields — mirrors the validation already present on POST /
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return res.status(400).json({ error: 'Project name must be a non-empty string' });
  }
  if (name !== undefined && name.trim().length > 255) {
    return res.status(400).json({ error: 'Project name must be at most 255 characters' });
  }
  if (description !== undefined && (typeof description !== 'string' || description.length > 10_000)) {
    return res.status(400).json({ error: 'Description must be text and at most 10,000 characters' });
  }
  if (aws_region !== undefined && (aws_region === null || aws_region === '')) {
    return res.status(400).json({ error: 'aws_region must be a non-empty string' });
  }
  if (aws_region !== undefined && !AWS_REGION_RE.test(aws_region)) {
    return res.status(400).json({ error: 'Invalid AWS region format' });
  }
  if (environment !== undefined && (environment === null || environment === '')) {
    return res.status(400).json({ error: 'environment must be a non-empty string' });
  }
  if (environment !== undefined && !VALID_ENVIRONMENTS.has(environment)) {
    return res.status(400).json({ error: 'Invalid environment. Use dev, test, stage, staging, or prod.' });
  }
  if (backend_config !== undefined && (backend_config === null || typeof backend_config !== 'object' || Array.isArray(backend_config))) {
    return res.status(400).json({ error: 'backend_config must be a JSON object' });
  }
  if (expected_revision !== undefined &&
      (!Number.isInteger(expected_revision) || expected_revision < 1)) {
    return res.status(400).json({ error: 'expected_revision must be a positive integer' });
  }
  try {
    const result = await db.withTransaction(async (client) => {
      const locked = await client.query(
        'SELECT revision FROM projects WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!locked.rows.length) throw Object.assign(new Error('Project not found'), { statusCode: 404 });
      const currentRevision = Number(locked.rows[0].revision || 1);
      if (expected_revision !== undefined && currentRevision !== expected_revision) {
        throw Object.assign(
          new Error('Project was changed by another session. Reload and retry.'),
          { statusCode: 409, code: 'PROJECT_REVISION_CONFLICT', currentRevision }
        );
      }

      let normalizedBackendConfig = backend_config;
      if (backend_config !== undefined) {
        const updateName = name?.trim() || project.name;
        const updateRegion = aws_region || project.aws_region;
        const safeName = updateName.replace(/[^a-z0-9-_]/gi, '-').toLowerCase();
        normalizedBackendConfig = {
          type: 's3',
          encrypt: true,
          ...backend_config,
          encrypt: true,
          bucket: backend_config.bucket || `${safeName}-terraform-state`,
          key: backend_config.key || `${safeName}/terraform.tfstate`,
          region: backend_config.region || updateRegion,
          dynamodb_table: backend_config.dynamodb_table || `${safeName}-terraform-locks`,
        };
      }

      const updated = await client.query(
        `UPDATE projects
            SET name          = COALESCE($1, name),
                description   = COALESCE($2, description),
                aws_region    = COALESCE($3, aws_region),
                environment   = COALESCE($4, environment),
                backend_config= COALESCE($5::jsonb, backend_config),
                revision      = revision + 1,
                updated_at    = NOW()
          WHERE id=$6
        RETURNING *`,
        [
          name        !== undefined ? name.trim()                         : null,
          description !== undefined ? description                         : null,
          aws_region  !== undefined ? aws_region                          : null,
          environment !== undefined ? environment                         : null,
          normalizedBackendConfig !== undefined ? JSON.stringify(normalizedBackendConfig) : null,
          req.params.id,
        ]
      );
      return updated.rows[0];
    });
    res.json(result);
  } catch (e) {
    if (e.statusCode === 409) {
      return res.status(409).json({
        error: e.message,
        code: e.code,
        current_revision: e.currentRevision,
      });
    }
    handleDbError(e, res, 'Failed to update project');
  }
});

// ─── Delete project ───────────────────────────────────────────────────────────
// BE-05 fix: removed requireRole('admin') — the owner-check below already allows
// either the project owner or an admin to delete. requireRole('admin') was blocking
// regular users from deleting their own projects.
router.delete('/:id', authMiddleware, audit('project.delete'), async (req, res) => {
  // Validate UUID before hitting DB to avoid "invalid input syntax for type uuid" errors
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid project ID' });
  // Only admins or owners can delete
  try {
    const proj = await db.query('SELECT user_id FROM projects WHERE id = $1', [req.params.id]);
    if (!proj.rows.length) return res.status(404).json({ error: 'Not found' });
    if (proj.rows[0].user_id !== req.user.id && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Only the owner or an admin can delete a project' });
    }
    await db.query('DELETE FROM projects WHERE id = $1', [req.params.id]);
    res.json({ deleted: true });
  } catch (e) { handleDbError(e, res, 'Failed to delete project'); }
});

// ─── Save resources ───────────────────────────────────────────────────────────
router.post('/:id/resources', authMiddleware, audit('project.resources.save'), async (req, res) => {
  const project = await authoriseProject(req, res, ['editor', 'deployer', 'admin']);
  if (!project) return;

  const { resources, full_hcl, expected_revision } = req.body;
  if (!Array.isArray(resources)) return res.status(400).json({ error: 'resources must be an array' });
  if (resources.length > 500) return res.status(400).json({ error: 'A project may contain at most 500 resources' });
  if (typeof full_hcl !== 'undefined' && typeof full_hcl !== 'string') {
    return res.status(400).json({ error: 'full_hcl must be a string' });
  }
  if (typeof full_hcl === 'string' && full_hcl.length > 2_000_000) {
    return res.status(413).json({ error: 'full_hcl payload too large (max 2 MB)' });
  }
  if (expected_revision !== undefined &&
      (!Number.isInteger(expected_revision) || expected_revision < 1)) {
    return res.status(400).json({ error: 'expected_revision must be a positive integer' });
  }
  for (const r of resources) {
    if (!r || typeof r !== 'object') return res.status(400).json({ error: 'Each resource must be a JSON object' });
    if (typeof r.service_type === 'string' && r.service_type.length > 100) {
      return res.status(400).json({ error: 'service_type must be at most 100 characters' });
    }
    if (typeof r.resource_name === 'string' && r.resource_name.length > 255) {
      return res.status(400).json({ error: 'resource_name must be at most 255 characters' });
    }
    if (typeof r.hcl_output === 'string' && r.hcl_output.length > 2_000_000) {
      return res.status(413).json({ error: 'Resource HCL payload too large (max 2 MB)' });
    }
  }
  const combinedSecretScan = [
    typeof full_hcl === 'string' ? full_hcl : '',
    ...resources.map(r => typeof r?.hcl_output === 'string' ? r.hcl_output : ''),
  ].join('\n');
  if (detectSecrets(combinedSecretScan).length > 0) {
    return res.status(400).json({
      error: 'Literal secret detected in HCL. Use aws_secretsmanager_secret_version or aws_ssm_parameter data sources instead.',
    });
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query(
      'SELECT revision FROM projects WHERE id=$1 FOR UPDATE',
      [req.params.id]
    );
    if (!locked.rows.length) {
      throw Object.assign(new Error('Project not found'), { statusCode: 404 });
    }
    const currentRevision = Number(locked.rows[0].revision || 1);
    if (expected_revision !== undefined && currentRevision !== expected_revision) {
      throw Object.assign(
        new Error('Project was changed by another session. Reload and retry.'),
        { statusCode: 409, code: 'PROJECT_REVISION_CONFLICT', currentRevision }
      );
    }

    // BUG-019 fix: column migration moved to ensureResourceColumns() at module
    // load time. ALTER TABLE acquires AccessExclusiveLock and must not run inside
    // every per-request transaction. If startup migration hasn't completed yet,
    // retry it here; the IF NOT EXISTS guards make it idempotent.
    if (!_resourcesColumnsReady) await ensureResourceColumns();

    // Detect whether the `annotations` column is jsonb or text so we can
    // construct an INSERT that matches the DB schema (some deployments
    // historically changed this column type).
    let annotationsIsJsonb = false;
    try {
      const colTypeRes = await client.query(
        "SELECT udt_name FROM information_schema.columns WHERE table_name='resources' AND column_name='annotations' LIMIT 1"
      );
      annotationsIsJsonb = colTypeRes.rows?.[0]?.udt_name === 'jsonb';
    } catch (e) { /* ignore - assume text by default */ }

    // Pre-build INSERT SQL according to annotations column type
    const insertSqlTemplate = annotationsIsJsonb
      ? `INSERT INTO resources
           (project_id, service_type, resource_name, config, is_module, module_source,
            hcl_output, position, variables, outputs, lifecycle_config,
            position_x, position_y, annotations)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14::jsonb)`
      : `INSERT INTO resources
           (project_id, service_type, resource_name, config, is_module, module_source,
            hcl_output, position, variables, outputs, lifecycle_config,
            position_x, position_y, annotations)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14)`;

    await client.query('DELETE FROM resources WHERE project_id = $1', [req.params.id]);
    for (let i = 0; i < resources.length; i++) {
      const r = resources[i];
      const hcl = stripHtml(r.hcl_output || '');

      // Defensive JSON handling: ensure config/variables/outputs/lifecycle_config
      // are valid JSON objects/arrays. If the client sent a string that isn't
      // valid JSON, coerce to an empty object/array to avoid Postgres JSON parse
      // errors which would fail the entire save operation.
      //
      // IMPORTANT: this function must ALWAYS return an object/array (never a
      // plain string), because pg sends strings as-is to Postgres. If a string
      // reaches a JSONB column, Postgres tries to parse it as JSON and fails
      // with "invalid input syntax for type json".
      function safeParse(value, fallback) {
        if (value === null || value === undefined) return fallback;
        if (typeof value === 'object') return value;
        if (typeof value === 'string') {
          // Try parsing once to handle normal JSON strings
          try {
            const first = JSON.parse(value);
            // If the result is still a string (double-encoded), parse again
            if (typeof first === 'string') {
              try { return JSON.parse(first); } catch { return fallback; /* never return a bare string */ }
            }
            return first;
          } catch (e1) {
            // best-effort: strip HTML fragments then re-try
            try {
              const cleaned = stripHtml(value);
              const first = JSON.parse(cleaned);
              if (typeof first === 'string') {
                try { return JSON.parse(first); } catch { return fallback; }
              }
              return first;
            } catch (e2) {
              return fallback; // always fall back to a safe object
            }
          }
        }
        return fallback;
      }

      const safeConfig = safeParse(r.config, {});
      const safeVars   = safeParse(r.variables, {});
      const safeOuts   = safeParse(r.outputs, {});
      const safeLife   = safeParse(r.lifecycle_config, {});

      const enforceJson = (v, fallback = {}) => {
        if (v === null || v === undefined) return fallback;
        if (typeof v === 'object' && !Array.isArray(v)) return v;
        return fallback;
      };

      const safeConfigObj = enforceJson(safeConfig, {});
      const safeVarsObj   = enforceJson(safeVars, {});
      const safeOutsObj   = enforceJson(safeOuts, {});
      const safeLifeObj   = enforceJson(safeLife, {});

      const normalizeJson = (val, fallback = {}) => {
        if (val === null || val === undefined) return fallback;
        if (typeof val === 'object') {
          try {
            return JSON.parse(JSON.stringify(val));
          } catch (err) {
            console.error('[projects] normalizeJson failed:', err.message, 'val:', val);
            return fallback;
          }
        }
        return fallback;
      };

      const finalConfig = normalizeJson(safeConfigObj, {});
      const finalVars = normalizeJson(safeVarsObj, {});
      const finalOuts = normalizeJson(safeOutsObj, {});
      const finalLife = normalizeJson(safeLifeObj, {});

      const jsonbParam = (val) => {
        try { return JSON.stringify(val); } catch (err) {
          console.error('[projects] jsonbParam failed:', err.message, 'val:', val);
          return JSON.stringify({});
        }
      };

      // Warn if secrets found in HCL (already blocked at the terraform route, belt-and-suspenders here)
      const secrets = detectSecrets(hcl);
      if (secrets.length > 0) {
        console.warn(`[projects] Secret detected in resource ${r.service_type} for project ${req.params.id}`);
      }

      try {
        // Preserve original raw config string in annotations if parsing failed
        let annotationsToSave = typeof r.annotations === 'string' && r.annotations.trim()
          ? r.annotations.trim()
          : (r.annotations && typeof r.annotations === 'object' ? r.annotations : null);
        const isModule = r.is_module === true || r.is_module === 'true';
        const positionX = Number(r.position?.x ?? 0) || 0;
        const positionY = Number(r.position?.y ?? 0) || 0;

        // Prepare annotations parameter according to detected DB column type.
        // When the DB column is jsonb we must pass valid JSON text (or null).
        const prepareAnnotationsParam = (val) => {
          if (val === null || val === undefined) return null;
          if (annotationsIsJsonb) {
            // If it's already an object, stringify it. If it's a string,
            // try parsing; otherwise wrap it in an object so it's valid JSON.
            if (typeof val === 'object') return JSON.stringify(val);
            if (typeof val === 'string') {
              try {
                const parsed = JSON.parse(val);
                return JSON.stringify(parsed);
              } catch (err) {
                return JSON.stringify({ text: val });
              }
            }
            return JSON.stringify({ value: String(val) });
          }
          // For plain text column, keep as string
          return typeof val === 'string' ? val : String(val);
        };

        let annotationsParam = prepareAnnotationsParam(annotationsToSave);

        const params = [
          req.params.id,                                          // $1  UUID
          r.service_type || 'unknown',                           // $2  VARCHAR
          r.resource_name || r.label || '',                      // $3  VARCHAR
          jsonbParam(finalConfig),                               // $4  JSONB
          isModule,                                              // $5  BOOLEAN
          r.module_source || '',                                 // $6  VARCHAR
          hcl,                                                   // $7  TEXT
          i,                                                     // $8  INT (position)
          jsonbParam(finalVars),                                 // $9  JSONB
          jsonbParam(finalOuts),                                 // $10 JSONB
          jsonbParam(finalLife),                                 // $11 JSONB
          positionX,                                             // $12 NUMERIC
          positionY,                                             // $13 NUMERIC
          annotationsParam,                                      // $14 TEXT/JSONB
        ];

        // If original config was a string and finalConfig is empty, stash raw config in annotations
        try {
          if (typeof r.config === 'string' && Object.keys(finalConfig || {}).length === 0 && r.config.trim()) {
            annotationsToSave = (annotationsToSave ? annotationsToSave + '\n' : '') + 'raw_config:' + r.config.slice(0, 1000);
            annotationsParam = prepareAnnotationsParam(annotationsToSave);
            params[13] = annotationsParam;
          }
        } catch (e) {}

        await client.query(insertSqlTemplate, params);
      } catch (e) {
        // BE-03 fix: replaced verbose payload dump with a terse structured log
        console.error('[projects] Failed inserting resource', { index: i, service_type: r.service_type, msg: e.message });
        throw e;
      }
    }
    await client.query(
      'UPDATE projects SET revision=revision+1, updated_at=NOW() WHERE id=$1',
      [req.params.id]
    );

    // Persist the full generated HCL on the project row so it can be restored
    // on next login even before the version history is loaded.
    // BUG-LASTHCL fix: this used to run `ALTER TABLE projects ADD COLUMN IF
    // NOT EXISTS last_hcl ...` inside this transaction on EVERY save — the
    // same ACCESS EXCLUSIVE-lock-on-every-request anti-pattern that BUG-019
    // and M-03 already fixed for every other column in this file (see the
    // ensureResourceColumns()/ensureVersionColumns() comments near the top).
    // This one column was simply missed; `last_hcl` is now asserted once at
    // startup in server.js's autoMigrate() alterStatements list instead.
    // BE-04 fix: persist the complete HCL supplied by the frontend (which includes
    // terraform {}, provider "aws" {}, backend {}, locals {}, variables {}, and
    // outputs {} blocks generated by buildFullHCL).  Fall back to per-resource
    // concatenation only when the caller omits full_hcl for backwards compat.
    const fullHclToSave = full_hcl
      ? stripHtml(full_hcl)
      : resources.map(r => stripHtml(r.hcl_output || '')).join('\n\n');
    await client.query(
      'UPDATE projects SET last_hcl=$1, updated_at=NOW() WHERE id=$2',
      [fullHclToSave, req.params.id]
    );

    await client.query('COMMIT');
    res.json({ saved: true, count: resources.length, revision: currentRevision + 1 });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    if (e.statusCode === 409) {
      return res.status(409).json({
        error: e.message,
        code: e.code,
        current_revision: e.currentRevision,
      });
    }
    handleDbError(e, res, 'Failed to save resources');
  } finally { client.release(); }
});

// ─── Version history ──────────────────────────────────────────────────────────
router.get('/:id/versions', authMiddleware, async (req, res) => {
  const project = await authoriseProject(req, res);
  if (!project) return;
  try {
    // SECURITY/PERF FIX (M-03): this used to re-run 6 ALTER TABLE ADD COLUMN
    // IF NOT EXISTS statements on every single request (each taking an
    // ACCESS EXCLUSIVE lock even when the column already exists). Replaced
    // with the one-time module-load check in ensureVersionColumns() above —
    // mirrors the BUG-019 fix already applied to `resources`.
    await ensureVersionColumns();

    const result = await db.query(
      `SELECT id, version_number, full_hcl, resource_count, cost_estimate_usd, checkov_passed, checkov_failed, change_summary, saved_at FROM project_versions WHERE project_id=$1 ORDER BY version_number DESC LIMIT 50`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (e) { handleDbError(e, res, 'Failed to fetch version history'); }
});

// ─── Save version snapshot ────────────────────────────────────────────────────
router.post('/:id/versions', authMiddleware, audit('project.version.save'), async (req, res) => {
  const project = await authoriseProject(req, res, ['editor', 'deployer', 'admin']);
  if (!project) return;
  const {
    full_hcl,
    resource_count,
    cost_estimate_usd,
    checkov_passed,
    checkov_failed,
    change_summary,
    expected_revision,
  } = req.body;
  if (typeof full_hcl !== 'string' || full_hcl.length > 2_000_000) {
    return res.status(400).json({ error: 'full_hcl must be a string and at most 2 MB' });
  }
  if (typeof change_summary === 'string' && change_summary.length > 10_000) {
    return res.status(400).json({ error: 'change_summary must be at most 10,000 characters' });
  }
  if (resource_count !== undefined &&
      (!Number.isInteger(Number(resource_count)) || Number(resource_count) < 0 || Number(resource_count) > 500)) {
    return res.status(400).json({ error: 'resource_count must be an integer from 0 to 500' });
  }
  for (const [field, value] of [
    ['cost_estimate_usd', cost_estimate_usd],
    ['checkov_passed', checkov_passed],
    ['checkov_failed', checkov_failed],
  ]) {
    if (value !== undefined && value !== null) {
      if (!Number.isFinite(Number(value)) || Number(value) < 0 ||
          (field !== 'cost_estimate_usd' && !Number.isInteger(Number(value)))) {
        return res.status(400).json({ error: `${field} must be a non-negative number` });
      }
    }
  }
  if (expected_revision !== undefined &&
      (!Number.isInteger(expected_revision) || expected_revision < 1)) {
    return res.status(400).json({ error: 'expected_revision must be a positive integer' });
  }
  try {
    await ensureVersionColumns();
    const result = await db.withTransaction(async (client) => {
      const locked = await client.query(
        'SELECT revision FROM projects WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!locked.rows.length) throw Object.assign(new Error('Project not found'), { statusCode: 404 });
      const currentRevision = Number(locked.rows[0].revision || 1);
      if (expected_revision !== undefined && currentRevision !== expected_revision) {
        throw Object.assign(
          new Error('Project was changed by another session. Reload and retry.'),
          { statusCode: 409, code: 'PROJECT_REVISION_CONFLICT', currentRevision }
        );
      }
      const inserted = await client.query(
        `INSERT INTO project_versions
           (project_id, version_number, full_hcl, resource_count,
            cost_estimate_usd, checkov_passed, checkov_failed, change_summary, saved_by)
         SELECT $1,
                COALESCE(MAX(version_number), 0) + 1,
                $2, $3, $4, $5, $6, $7, $8
           FROM project_versions
          WHERE project_id = $1
         RETURNING *`,
        [req.params.id,
         stripHtml(full_hcl || ''), resource_count || 0,
         cost_estimate_usd || null, checkov_passed || 0, checkov_failed || 0,
         change_summary || '', req.user.id]
      );
      await client.query(
        'UPDATE projects SET revision=revision+1, updated_at=NOW() WHERE id=$1',
        [req.params.id]
      );
      return { version: inserted.rows[0], revision: currentRevision + 1 };
    });
    res.status(201).json({ ...result.version, project_revision: result.revision });
  } catch (e) {
    if (e.statusCode === 409) {
      return res.status(409).json({
        error: e.message,
        code: e.code,
        current_revision: e.currentRevision,
      });
    }
    // FIX: INSERT…SELECT MAX+1 is not atomic under concurrent load; two requests
    // reading the same MAX both compute the same next version number and hit the
    // UNIQUE(project_id, version_number) constraint.  Catch PG error 23505 and
    // surface a 409 Conflict instead of an opaque 500, so callers can retry.
    if (e.code === '23505') {
      return res.status(409).json({
        error: 'Version number conflict — another save is in progress. Please retry.',
      });
    }
    handleDbError(e, res, 'Failed to save version');
  }
});

// ─── Version diff ─────────────────────────────────────────────────────────────
router.get('/:id/versions/diff', authMiddleware, async (req, res) => {
  const project = await authoriseProject(req, res);
  if (!project) return;

  const { a, b } = req.query; // version numbers
  if (!a || !b) return res.status(400).json({ error: 'Query params a and b (version numbers) required' });
  if (!/^\d+$/.test(String(a)) || !/^\d+$/.test(String(b))) {
    return res.status(400).json({ error: 'Version numbers must be integers' });
  }

  try {
    const result = await db.query(
      'SELECT version_number, full_hcl FROM project_versions WHERE project_id=$1 AND version_number = ANY($2)',
      [req.params.id, [parseInt(a, 10), parseInt(b, 10)]]
    );
    const parsedA = parseInt(a, 10);
    const parsedB = parseInt(b, 10);
    const map = Object.fromEntries(result.rows.map(r => [r.version_number, r.full_hcl]));
    if (!Object.prototype.hasOwnProperty.call(map, parsedA) ||
        !Object.prototype.hasOwnProperty.call(map, parsedB)) {
      return res.status(404).json({ error: 'One or both versions not found' });
    }
    res.json({ a: parsedA, b: parsedB, hcl_a: map[parsedA], hcl_b: map[parsedB] });
  } catch (e) { handleDbError(e, res, 'Failed to compute version diff'); }
});

// ─── Project members ──────────────────────────────────────────────────────────
router.get('/:id/members', authMiddleware, async (req, res) => {
  const project = await authoriseProject(req, res);
  if (!project) return;
  try {
    const result = await db.query(
      `SELECT pm.id, pm.role, pm.invited_at, pm.accepted_at,
              u.email, u.id as user_id
       FROM project_members pm JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = $1`,
      [req.params.id]
    );
    res.json(result.rows);
  } catch (e) { handleDbError(e, res, 'Failed to fetch project members'); }
});

router.post('/:id/members', authMiddleware, requireRole('user'), audit('project.member.invite'), async (req, res) => {
  const project = await authoriseProject(req, res, ['editor', 'deployer', 'admin']);
  if (!project) return;
  if (project.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only the project owner or admin can invite members' });
  }
  const { email, role = 'editor' } = req.body;
  if (!email) return res.status(400).json({ error: 'email required' });
  if (!['viewer', 'editor', 'deployer'].includes(role)) {
    return res.status(400).json({ error: 'role must be viewer, editor, or deployer' });
  }
  try {
    const userRes = await db.query('SELECT id FROM users WHERE email = $1', [email.toLowerCase()]);
    if (!userRes.rows.length) return res.status(404).json({ error: 'User not found. They must register first.' });
    const inviteeId = userRes.rows[0].id;
    if (inviteeId === req.user.id) {
      return res.status(400).json({ error: 'You cannot invite yourself to this project' });
    }

    await db.query(
      `INSERT INTO project_members (project_id, user_id, role, invited_by)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [req.params.id, inviteeId, role, req.user.id]
    );

    // Let the invitee know — without this, an invited user had no way to
    // discover the pending invitation short of guessing to check a project
    // they don't own yet.
    createNotification(inviteeId, {
      type: 'member.invited',
      title: `You've been invited to "${project.name}"`,
      body: `${req.user.email} invited you as ${role}.`,
      link: `/team/${req.params.id}`,
      actor_id: req.user.id,
    }).catch(() => {});

    res.json({ invited: true, email, role });
  } catch (e) { handleDbError(e, res, 'Failed to invite member'); }
});

router.delete('/:id/members/:userId', authMiddleware, audit('project.member.remove'), async (req, res) => {
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user ID' });

  // Self-removal (declining a pending invite, or leaving a project you've
  // already joined) is always allowed and doesn't need authoriseProject —
  // that check requires accepted_at IS NOT NULL, which would incorrectly
  // block a pending invitee from removing their own not-yet-accepted row.
  if (req.params.userId === req.user.id) {
    if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid project ID' });
    try {
      await db.query('DELETE FROM project_members WHERE project_id=$1 AND user_id=$2', [req.params.id, req.params.userId]);
      return res.json({ removed: true });
    } catch (e) { return handleDbError(e, res, 'Failed to remove member'); }
  }

  const project = await authoriseProject(req, res, ['editor', 'deployer', 'admin']);
  if (!project) return;
  if (project.user_id !== req.user.id && req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Only the project owner or admin can remove members' });
  }
  try {
    await db.query('DELETE FROM project_members WHERE project_id=$1 AND user_id=$2', [req.params.id, req.params.userId]);
    res.json({ removed: true });
  } catch (e) { handleDbError(e, res, 'Failed to remove member'); }
});

// BE-11 fix: the invitation flow inserts a project_members row with accepted_at = NULL,
// but authoriseProject only grants access when accepted_at IS NOT NULL.  Without this
// endpoint accepted_at could never be set and every invited member was permanently locked
// out.  Only the invitee themselves may accept their own invitation.
router.put('/:id/members/:userId/accept', authMiddleware, audit('project.member.accept'), async (req, res) => {
  // Only the invited user may accept their own invitation.
  if (!UUID_RE.test(req.params.userId)) return res.status(400).json({ error: 'Invalid user ID' });
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid project ID' });
  if (req.user.id !== req.params.userId) {
    return res.status(403).json({ error: 'You can only accept your own invitation' });
  }
  try {
    const result = await db.query(
      `UPDATE project_members
          SET accepted_at = NOW()
        WHERE project_id = $1
          AND user_id    = $2
          AND accepted_at IS NULL
        RETURNING id, role`,
      [req.params.id, req.params.userId]
    );
    if (!result.rows.length) {
      // Either no pending invitation exists or it was already accepted.
      const existing = await db.query(
        'SELECT accepted_at FROM project_members WHERE project_id=$1 AND user_id=$2',
        [req.params.id, req.params.userId]
      );
      if (!existing.rows.length) return res.status(404).json({ error: 'No invitation found for this project' });
      if (existing.rows[0].accepted_at) return res.status(409).json({ error: 'Invitation already accepted' });
      return res.status(404).json({ error: 'Invitation could not be accepted' });
    }
    res.json({ accepted: true, role: result.rows[0]?.role });
  } catch (e) { handleDbError(e, res, 'Failed to accept invitation'); }
});

module.exports = router;
// BUG-STARTUP-RACE fix: exposed so server.js can explicitly await these
// once autoMigrate() has created the base tables, instead of relying purely
// on the module-load-time call above (which loses the race on a fresh
// database) and the per-request lazy retry below.
module.exports.ensureResourceColumns = ensureResourceColumns;
module.exports.ensureVersionColumns  = ensureVersionColumns;
