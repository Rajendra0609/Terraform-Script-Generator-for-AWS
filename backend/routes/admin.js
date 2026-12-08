'use strict';
/**
 * /api/admin — Phase 3: Full admin panel backend
 *
 * All routes require admin role.
 *
 * Routes:
 *   GET  /api/admin/metrics         platform metrics dashboard
 *   GET  /api/admin/users           list all users (paginated)
 *   GET  /api/admin/users/:id       get single user
 *   PUT  /api/admin/users/:id/role  change user role
 *   PUT  /api/admin/users/:id/suspend  suspend/unsuspend user
 *   DELETE /api/admin/users/:id     delete user (and all their data)
 *   GET  /api/admin/projects        all projects across all users
 *   POST /api/admin/sanitize-hcl   HCL sanitization pass
 *   GET  /api/admin/system          system / env status
 */
const router   = require('express').Router();
const db       = require('../db/connection');
const { handleDbError } = require('../utils/errorHandler');
const { stripHtml } = require('../utils/sanitize');
const { authMiddleware, requireRole, ROLE_LEVELS } = require('../middleware/auth');
const { audit, attachAuditResponseHook } = require('../middleware/audit');

const UUID_RE    = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_ROLES = Object.keys(ROLE_LEVELS);
const ADMIN_LAST_USER_LOCK_KEY = 911412;

router.use(authMiddleware, requireRole('admin'));
// SECURITY FIX (H-01): audit() on this router's mutating routes (role
// promotion, user deletion, etc.) was a silent no-op without this hook —
// see backend/middleware/audit.js for how the two pieces fit together.
router.use(attachAuditResponseHook);

// ─── GET /api/admin/metrics ───────────────────────────────────────────────────
router.get('/metrics', async (req, res) => {
  try {
    const [users, projects, resources, execJobs, auditLogs, policyRules, changReqs, notifs] = await Promise.all([
      db.query(`
        SELECT
          COUNT(*)                                         AS total,
          COUNT(*) FILTER (WHERE role='admin')             AS admins,
          COUNT(*) FILTER (WHERE role='deployer')          AS deployers,
          COUNT(*) FILTER (WHERE role='editor')            AS editors,
          COUNT(*) FILTER (WHERE role='user')              AS users,
          COUNT(*) FILTER (WHERE role='viewer')            AS viewers,
          COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '7 days') AS new_this_week
        FROM users
      `),
      db.query(`
        SELECT
          COUNT(*)                                              AS total,
          COUNT(DISTINCT aws_region)                            AS regions,
          COUNT(DISTINCT environment)                           AS environments,
          COUNT(*) FILTER (WHERE updated_at > NOW() - INTERVAL '7 days') AS active_this_week
        FROM projects
      `),
      db.query('SELECT COUNT(*) AS total, COUNT(DISTINCT service_type) AS unique_types FROM resources'),
      db.query(`
        SELECT
          COUNT(*)                                             AS total,
          COUNT(*) FILTER (WHERE status='succeeded')           AS succeeded,
          COUNT(*) FILTER (WHERE status='failed')              AS failed,
          COUNT(*) FILTER (WHERE status='running')             AS running,
          COUNT(*) FILTER (WHERE type='plan')                  AS plans,
          COUNT(*) FILTER (WHERE type='apply')                 AS applies,
          COUNT(*) FILTER (WHERE queued_at > NOW() - INTERVAL '24 hours') AS last_24h
        FROM execution_jobs
      `),
      db.query(`SELECT COUNT(*) AS total FROM audit_logs WHERE created_at > NOW() - INTERVAL '24 hours'`),
      db.query(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE enabled) AS enabled FROM policy_rules`).catch(() => ({ rows: [{ total: 0, enabled: 0 }] })),
      db.query(`
        SELECT COUNT(*) AS total,
               COUNT(*) FILTER (WHERE status='open') AS open,
               COUNT(*) FILTER (WHERE status='approved') AS approved
        FROM change_requests
      `).catch(() => ({ rows: [{ total: 0, open: 0, approved: 0 }] })),
      db.query(`SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE read_at IS NULL) AS unread FROM notifications`).catch(() => ({ rows: [{ total: 0, unread: 0 }] })),
    ]);

    // Top services
    const topServices = await db.query(`
      SELECT service_type, COUNT(*) AS count
      FROM resources GROUP BY service_type
      ORDER BY count DESC LIMIT 10
    `);

    // Daily activity (last 14 days)
    const dailyActivity = await db.query(`
      SELECT DATE(created_at) AS date, COUNT(*) AS count
      FROM audit_logs
      WHERE created_at > NOW() - INTERVAL '14 days'
      GROUP BY DATE(created_at)
      ORDER BY date DESC
    `);

    res.json({
      users:         users.rows[0],
      projects:      projects.rows[0],
      resources:     resources.rows[0],
      execution:     execJobs.rows[0],
      audit_24h:     parseInt(auditLogs.rows[0].total, 10),
      policies:      policyRules.rows[0],
      change_requests: changReqs.rows[0],
      notifications: notifs.rows[0],
      top_services:  topServices.rows,
      daily_activity: dailyActivity.rows,
      generated_at:  new Date().toISOString(),
    });
  } catch (e) {
    handleDbError(e, res, 'Failed to fetch metrics');
  }
});

// ─── GET /api/admin/users ─────────────────────────────────────────────────────
router.get('/users', async (req, res) => {
  const { search, role, limit = 50, offset = 0 } = req.query;

  const conditions = [];
  const params = [];

  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    conditions.push(`LOWER(email) LIKE $${params.length}`);
  }
  if (role && VALID_ROLES.includes(role)) {
    params.push(role);
    conditions.push(`u.role = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(Math.min(parseInt(limit, 10), 200));
  params.push(Math.max(parseInt(offset, 10), 0));

  try {
    const countRes = await db.query(
      `SELECT COUNT(*) FROM users u ${where}`,
      params.slice(0, params.length - 2)
    );

    const { rows } = await db.query(`
      SELECT
        u.id, u.email, u.role, u.created_at,
        (SELECT COUNT(*) FROM projects WHERE user_id = u.id)     AS project_count,
        (SELECT COUNT(*) FROM execution_jobs WHERE user_id = u.id) AS job_count,
        (SELECT MAX(created_at) FROM audit_logs WHERE user_id = u.id) AS last_active
      FROM users u
      ${where}
      ORDER BY u.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);

    res.json({
      total: parseInt(countRes.rows[0].count, 10),
      users: rows,
    });
  } catch (e) {
    handleDbError(e, res, 'Failed to fetch users');
  }
});

// ─── GET /api/admin/users/:id ─────────────────────────────────────────────────
router.get('/users/:id', async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
  try {
    const { rows } = await db.query(`
      SELECT u.id, u.email, u.role, u.created_at,
        (SELECT COUNT(*) FROM projects WHERE user_id=u.id)     AS project_count,
        (SELECT COUNT(*) FROM execution_jobs WHERE user_id=u.id) AS job_count,
        (SELECT json_agg(p ORDER BY p.updated_at DESC)
         FROM (SELECT id, name, environment, aws_region, updated_at FROM projects WHERE user_id=u.id LIMIT 5) p
        ) AS recent_projects
      FROM users u WHERE u.id=$1
    `, [req.params.id]);

    if (!rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(rows[0]);
  } catch (e) {
    handleDbError(e, res, 'Failed to fetch user');
  }
});

// ─── PUT /api/admin/users/:id/role ───────────────────────────────────────────
router.put('/users/:id/role', audit('admin.user.role_change'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
  const { role } = req.body;

  if (!role || !VALID_ROLES.includes(role)) {
    return res.status(400).json({ error: `Role must be one of: ${VALID_ROLES.join(', ')}` });
  }

  // Prevent admin from demoting themselves
  if (req.params.id === req.user.id && role !== 'admin') {
    return res.status(400).json({ error: 'You cannot change your own admin role' });
  }

  try {
    // SECURITY FIX (M-08): the self-demotion check above only stops an
    // admin from touching their OWN account — nothing previously stopped
    // Admin A from demoting Admin B when B was the only other admin,
    // leaving the system with zero admins and no supported recovery path.
    // The target row is locked (`FOR UPDATE`) and the admin count re-checked
    // inside the same transaction as the UPDATE, so two concurrent demote
    // requests targeting two different admins can't both read "count > 1"
    // and race past each other (the same TOCTOU pattern withTransaction()
    // was introduced for — see its doc comment / the C-11 fix).
    const updated = await db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_LAST_USER_LOCK_KEY]);
      const { rows: targetRows } = await client.query(
        'SELECT id, role FROM users WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!targetRows.length) return null;
      const target = targetRows[0];

      if (target.role === 'admin' && role !== 'admin') {
        const { rows: countRows } = await client.query(
          `SELECT COUNT(*) AS admins FROM users WHERE role='admin'`
        );
        if (parseInt(countRows[0].admins, 10) <= 1) {
          const err = new Error('Cannot remove the last remaining admin. Promote another user to admin first.');
          err.statusCode = 409;
          throw err;
        }
      }

      const { rows } = await client.query(
        `UPDATE users
            SET role=$1,
                auth_session_version=COALESCE(auth_session_version,0)+1
          WHERE id=$2
          RETURNING id, email, role`,
        [role, req.params.id]
      );
      await client.query(
        'UPDATE refresh_tokens SET revoked=true WHERE user_id=$1',
        [req.params.id]
      ).catch(() => {});
      return rows[0] || null;
    });

    if (!updated) return res.status(404).json({ error: 'User not found' });
    res.json(updated);
  } catch (e) {
    if (e.statusCode === 409) return res.status(409).json({ error: e.message });
    handleDbError(e, res, 'Failed to update user role');
  }
});

// Suspend or restore an account.
router.put('/users/:id/suspend', audit('admin.user.suspend'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });
  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot suspend your own account' });
  }
  const { suspended } = req.body;
  if (typeof suspended !== 'boolean') {
    return res.status(400).json({ error: 'suspended must be a boolean' });
  }

  try {
    const updated = await db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_LAST_USER_LOCK_KEY]);
      const target = await client.query(
        'SELECT id, role FROM users WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!target.rows.length) return null;

      if (target.rows[0].role === 'admin' && suspended) {
        const count = await client.query(
          "SELECT COUNT(*) AS admins FROM users WHERE role='admin' AND suspended_at IS NULL"
        );
        if (parseInt(count.rows[0].admins, 10) <= 1) {
          const err = new Error('Cannot suspend the last active admin.');
          err.statusCode = 409;
          throw err;
        }
      }

      const result = await client.query(
        `UPDATE users
            SET suspended_at = CASE WHEN $2 THEN NOW() ELSE NULL END,
                auth_session_version=COALESCE(auth_session_version,0)+1
          WHERE id=$1
         RETURNING id, email, role, suspended_at`,
        [req.params.id, suspended]
      );
      await client.query(
        'UPDATE refresh_tokens SET revoked=true WHERE user_id=$1',
        [req.params.id]
      ).catch(() => {});
      return result.rows[0] || null;
    });

    if (!updated) return res.status(404).json({ error: 'User not found' });
    res.json(updated);
  } catch (e) {
    if (e.statusCode === 409) return res.status(409).json({ error: e.message });
    handleDbError(e, res, 'Failed to update suspension status');
  }
});

// ─── DELETE /api/admin/users/:id ──────────────────────────────────────────────
router.delete('/users/:id', audit('admin.user.delete'), async (req, res) => {
  if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid user ID' });

  if (req.params.id === req.user.id) {
    return res.status(400).json({ error: 'You cannot delete your own account' });
  }

  try {
    // SECURITY FIX (M-08): same last-admin protection as the role-change
    // route above, applied to deletion — deleting the only other admin is
    // just as capable of zeroing out the admin population as demoting them.
    const deleted = await db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [ADMIN_LAST_USER_LOCK_KEY]);
      const { rows: targetRows } = await client.query(
        'SELECT id, role FROM users WHERE id=$1 FOR UPDATE',
        [req.params.id]
      );
      if (!targetRows.length) return false;
      const target = targetRows[0];

      if (target.role === 'admin') {
        const { rows: countRows } = await client.query(
          `SELECT COUNT(*) AS admins FROM users WHERE role='admin'`
        );
        if (parseInt(countRows[0].admins, 10) <= 1) {
          const err = new Error('Cannot delete the last remaining admin. Promote another user to admin first.');
          err.statusCode = 409;
          throw err;
        }
      }

      const { rowCount } = await client.query('DELETE FROM users WHERE id=$1', [req.params.id]);
      return rowCount > 0;
    });

    if (!deleted) return res.status(404).json({ error: 'User not found' });
    res.json({ deleted: true });
  } catch (e) {
    if (e.statusCode === 409) return res.status(409).json({ error: e.message });
    handleDbError(e, res, 'Failed to delete user');
  }
});

// ─── GET /api/admin/projects ──────────────────────────────────────────────────
router.get('/projects', async (req, res) => {
  const { limit = 50, offset = 0, search, user_id } = req.query;
  const conditions = [];
  const params = [];

  if (search) {
    params.push(`%${search.toLowerCase()}%`);
    conditions.push(`LOWER(p.name) LIKE $${params.length}`);
  }
  if (user_id && UUID_RE.test(user_id)) {
    params.push(user_id);
    conditions.push(`p.user_id = $${params.length}`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(Math.min(parseInt(limit, 10), 200));
  params.push(Math.max(parseInt(offset, 10), 0));

  try {
    const { rows } = await db.query(`
      SELECT p.*, u.email AS owner_email,
             (SELECT COUNT(*) FROM resources WHERE project_id=p.id) AS resource_count
      FROM projects p
      LEFT JOIN users u ON u.id=p.user_id
      ${where}
      ORDER BY p.updated_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}
    `, params);
    res.json(rows);
  } catch (e) {
    handleDbError(e, res, 'Failed to fetch projects');
  }
});

// ─── GET /api/admin/system ────────────────────────────────────────────────────
router.get('/system', async (req, res) => {
  const checks = {};

  // Database
  try {
    await db.query('SELECT 1');
    checks.database = { status: 'ok' };
  } catch (e) {
    // SECURITY FIX (H-04): even on an admin-only endpoint, raw driver text
    // is unnecessary reconnaissance detail for a caller who only needs to
    // know whether the DB is reachable. Full detail still goes to the
    // server log; NODE_ENV-aware detail mirrors the global handler in
    // server.js and every other route's handleDbError() call.
    console.error('[admin] /system database check failed:', e.message);
    checks.database = {
      status: 'error',
      error: process.env.NODE_ENV !== 'production' ? e.message : 'Database unreachable',
    };
  }

  // Redis
  try {
    const { probeRedis } = require('../services/jobQueue');
    if (typeof probeRedis === 'function') {
      const ok = await probeRedis(2000);
      checks.redis = { status: ok ? 'ok' : 'unavailable' };
    } else {
      checks.redis = { status: 'unknown' };
    }
  } catch {
    checks.redis = { status: 'unknown' };
  }

  // OPA
  const { findOpaBinary } = require('../services/opaEval');
  const opaBin = typeof findOpaBinary === 'function' ? await findOpaBinary().catch(() => null) : null;
  checks.opa = { status: opaBin ? 'available' : 'not-installed', path: opaBin || null };

  res.json({
    checks,
    env: {
      node_env:     process.env.NODE_ENV || 'development',
      database_url: process.env.DATABASE_URL ? '✓ configured' : '✗ missing',
      redis_url:    process.env.REDIS_URL    ? '✓ configured' : '✗ missing',
      encrypt_key:  process.env.ENCRYPT_KEY  ? '✓ configured' : '✗ missing',
      smtp:         process.env.SMTP_USER    ? '✓ configured' : '✗ missing',
    },
    uptime_seconds: Math.floor(process.uptime()),
    memory_mb: Math.round(process.memoryUsage().rss / 1024 / 1024),
  });
});

// ─── POST /api/admin/sanitize-hcl ────────────────────────────────────────────
router.post('/sanitize-hcl', async (req, res) => {
  try {
    const results = { resources: 0, project_versions: 0 };
    const r = await db.query(
      "SELECT id, hcl_output FROM resources WHERE hcl_output IS NOT NULL AND (hcl_output LIKE '%<%' OR hcl_output LIKE '%color:%')"
    );
    for (const row of r.rows) {
      const cleaned = stripHtml(row.hcl_output);
      if (cleaned !== row.hcl_output) {
        await db.query('UPDATE resources SET hcl_output=$1 WHERE id=$2', [cleaned, row.id]);
        results.resources++;
      }
    }

    const v = await db.query(
      "SELECT id, full_hcl FROM project_versions WHERE full_hcl IS NOT NULL AND (full_hcl LIKE '%<%' OR full_hcl LIKE '%color:%')"
    );
    for (const row of v.rows) {
      const cleaned = stripHtml(row.full_hcl);
      if (cleaned !== row.full_hcl) {
        await db.query('UPDATE project_versions SET full_hcl=$1 WHERE id=$2', [cleaned, row.id]);
        results.project_versions++;
      }
    }

    res.json({ success: true, sanitized: results });
  } catch (e) {
    handleDbError(e, res, 'HCL sanitization pass failed', 500);
  }
});

module.exports = router;
