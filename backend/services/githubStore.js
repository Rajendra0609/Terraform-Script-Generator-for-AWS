'use strict';
/**
 * Persists each user's GitHub token, encrypted at rest.
 *
 * awsCrypto.js throws at require()-time when ENCRYPT_KEY is missing, so it is
 * required lazily here: a missing key surfaces as an error on the GitHub
 * routes only, not as a crash at server start (same pattern as routes/terraform.js).
 */
const db = require('../db/connection');

let schemaReady = null;
let projectSchemaReady = null;

/** Idempotent, memoised: creates the table on first use in this process. */
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = db.query("SELECT to_regclass('github_connections') AS reg")
      .then(({ rows }) => {
        if (!rows[0]?.reg) throw new Error('GitHub connection schema is missing. Run database migrations.');
      })
      .catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

/** Project-level connection managed by the project owner or a system admin. */
function ensureProjectSchema() {
  if (!projectSchemaReady) {
    projectSchemaReady = db.query("SELECT to_regclass('github_project_connections') AS reg")
      .then(({ rows }) => {
        if (!rows[0]?.reg) throw new Error('GitHub project schema is missing. Run database migrations.');
      })
      .catch((err) => { projectSchemaReady = null; throw err; });
  }
  return projectSchemaReady;
}

async function saveConnection(userId, token, viewer) {
  await ensureSchema();
  const { encrypt } = require('../utils/awsCrypto');
  await db.query(
    `INSERT INTO github_connections (user_id, encrypted_token, login, scopes, created_at, updated_at)
     VALUES ($1, $2, $3, $4, NOW(), NOW())
     ON CONFLICT (user_id) DO UPDATE
       SET encrypted_token = EXCLUDED.encrypted_token,
           login = EXCLUDED.login,
           scopes = EXCLUDED.scopes,
           updated_at = NOW()`,
    [userId, encrypt(token), viewer.login, viewer.scopes || null]
  );
}

/** Metadata only — never includes the token. */
async function getConnectionMeta(userId) {
  await ensureSchema();
  const { rows } = await db.query(
    'SELECT login, scopes, created_at FROM github_connections WHERE user_id = $1',
    [userId]
  );
  if (!rows[0]) return null;
  return { login: rows[0].login, scopes: rows[0].scopes, connectedAt: rows[0].created_at };
}

/** Decrypted token for server-side calls. Only the GitHub routes use this. */
async function getConnection(userId) {
  await ensureSchema();
  const { rows } = await db.query(
    'SELECT encrypted_token, login FROM github_connections WHERE user_id = $1',
    [userId]
  );
  if (!rows[0]) return null;
  const { decrypt } = require('../utils/awsCrypto');
  return { token: decrypt(rows[0].encrypted_token), login: rows[0].login };
}

async function deleteConnection(userId) {
  await ensureSchema();
  const res = await db.query('DELETE FROM github_connections WHERE user_id = $1', [userId]);
  return res.rowCount > 0;
}

async function saveProjectConnection(projectId, userId, token, viewer) {
  await ensureProjectSchema();
  const { encrypt } = require('../utils/awsCrypto');
  await db.query(
    `INSERT INTO github_project_connections
       (project_id, encrypted_token, login, scopes, created_by, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
     ON CONFLICT (project_id) DO UPDATE
       SET encrypted_token = EXCLUDED.encrypted_token,
           login = EXCLUDED.login,
           scopes = EXCLUDED.scopes,
           created_by = EXCLUDED.created_by,
           updated_at = NOW()`,
    [projectId, encrypt(token), viewer.login, viewer.scopes || null, userId]
  );
}

async function getProjectConnectionMeta(projectId) {
  await ensureProjectSchema();
  const { rows } = await db.query(
    'SELECT login, scopes, created_by, created_at, updated_at FROM github_project_connections WHERE project_id = $1',
    [projectId]
  );
  if (!rows[0]) return null;
  return {
    login: rows[0].login,
    scopes: rows[0].scopes,
    createdBy: rows[0].created_by,
    connectedAt: rows[0].created_at,
    updatedAt: rows[0].updated_at,
  };
}

async function getProjectConnection(projectId) {
  await ensureProjectSchema();
  const { rows } = await db.query(
    'SELECT encrypted_token, login FROM github_project_connections WHERE project_id = $1',
    [projectId]
  );
  if (!rows[0]) return null;
  const { decrypt } = require('../utils/awsCrypto');
  return { token: decrypt(rows[0].encrypted_token), login: rows[0].login };
}

async function deleteProjectConnection(projectId) {
  await ensureProjectSchema();
  const res = await db.query('DELETE FROM github_project_connections WHERE project_id = $1', [projectId]);
  return res.rowCount > 0;
}

module.exports = {
  ensureSchema,
  saveConnection,
  getConnectionMeta,
  getConnection,
  deleteConnection,
  ensureProjectSchema,
  saveProjectConnection,
  getProjectConnectionMeta,
  getProjectConnection,
  deleteProjectConnection,
};
