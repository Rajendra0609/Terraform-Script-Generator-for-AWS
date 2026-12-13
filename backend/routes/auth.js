'use strict';
const router = require('express').Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db/connection');
const {
  authMiddleware,
  authMiddlewareAllowUnverified,
  signAccessToken,
  signRefreshToken,
  JWT_REFRESH_SECRET,
} = require('../middleware/auth');
const jwt = require('jsonwebtoken');
const { sendPasswordReset, sendVerificationEmail } = require('../services/mailer');
const { validatePassword } = require('../utils/passwordPolicy');

// SECURITY FIX (C-11): arbitrary fixed key for the Postgres advisory lock
// that serialises the register endpoint's count-check + insert sequence.
// Any stable int works — this is just a namespacing convention so it can't
// collide with an advisory lock some other part of the app might take.
const ADVISORY_LOCK_KEY = 911411;

const PASSWORD_MIN_LENGTH = 8;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isEmailConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

let authSchemaPromise = null;
async function ensureAuthSchema() {
  if (authSchemaPromise) return authSchemaPromise;
  authSchemaPromise = (async () => {
    const { rows } = await db.query(
      `SELECT to_regclass('users') AS users_reg,
              to_regclass('refresh_tokens') AS refresh_reg`
    );
    if (!rows[0]?.users_reg || !rows[0]?.refresh_reg) {
      throw new Error('Authentication schema is missing. Run database migrations before starting TFGen.');
    }
  })();
  return authSchemaPromise;
}

// ─── Register ────────────────────────────────────────────────────────────────
router.post('/register', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password must be strings' });
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (normalizedEmail.length > 254) {
    return res.status(400).json({ error: 'Email address is too long (maximum 254 characters)' });
  }
  if (!EMAIL_RE.test(normalizedEmail)) return res.status(400).json({ error: 'Invalid email format' });
  if (password.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
  }
  // SECURITY FIX (L-07): length alone let through trivially guessable
  // passwords ("password1", "12345678", ...). validatePassword() adds a
  // modest complexity backstop plus an HIBP breached-password check (see
  // utils/passwordPolicy.js — fails open on network error, never blocks
  // registration because a third-party API is unreachable).
  const passwordError = await validatePassword(password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  try {
    await ensureAuthSchema();
    const salt = await bcrypt.genSalt(12);
    const password_hash = await bcrypt.hash(password, salt);

    // SECURITY FIX (C-12): registration no longer creates a fully-verified,
    // immediately-linkable account. A random token is issued and emailed to
    // the address supplied; email_verified stays false until GET
    // /verify-email confirms it. upsertOAuthUser() (routes/oauth.js) refuses
    // to auto-link an OAuth identity to an unverified row by email match —
    // this is what actually closes the pre-hijacking chain described in
    // C-12: an attacker can still register someone else's address, but they
    // can no longer get the real owner's later "Sign in with Google" click
    // silently merged into the account they control.
    const rawVerifyToken = crypto.randomBytes(32).toString('hex');
    const verifyTokenHash = hashToken(rawVerifyToken);
    const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h

    // Serialise duplicate-check + insert so concurrent registrations for the
    // same address cannot create duplicate rows.
    const user = await db.withTransaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [ADVISORY_LOCK_KEY]);

      const existing = await client.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
      if (existing.rows.length > 0) {
        const err = new Error('Email is already registered. Sign in instead or use Forgot password.');
        err.statusCode = 409;
        throw err;
      }

      const assignedRole = 'user';

      const result = await client.query(
        `INSERT INTO users (email, password_hash, role, email_verified, email_verify_token, email_verify_token_expires_at)
         VALUES ($1, $2, $3, false, $4, $5)
         RETURNING id, email, role, email_verified, created_at`,
        [normalizedEmail, password_hash, assignedRole, verifyTokenHash, verifyExpires]
      );
      return result.rows[0];
    });

    // Mail delivery is non-blocking: SMTP outages must not leave registration pending.
    const emailDelivery = isEmailConfigured() ? 'queued' : 'not_configured';
    if (emailDelivery === 'queued') {
      sendVerificationEmail(normalizedEmail, rawVerifyToken).catch((mailErr) => {
        console.error('[auth] failed to send verification email:', mailErr.message);
      });
    } else {
      console.warn('[auth] SMTP is not configured — verification email was not sent');
    }
    res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
    res.status(201).json({
      verificationRequired: true,
      emailDelivery,
      email: normalizedEmail,
      user: safeUser(user),
    });
  } catch (e) {
    if (e.statusCode === 409) return res.status(409).json({ error: e.message });
    if (e.code === '23505') {
      return res.status(409).json({ error: 'Email is already registered. Sign in instead or use Forgot password.' });
    }
    console.error('[auth] register error:', e.message);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// ─── Verify email ─────────────────────────────────────────────────────────────
// SECURITY FIX (C-12): confirms ownership of the address used at
// registration. Until this succeeds, email_verified stays false and
// upsertOAuthUser() (routes/oauth.js) will refuse to auto-link an OAuth
// identity to this row by email match.
router.get('/verify-email', async (req, res) => {
  const { token } = req.query;
  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'Verification token required' });
  }
  try {
    await ensureAuthSchema();
    const tokenHash = hashToken(token);
    const result = await db.query(
      `UPDATE users
       SET email_verified=true,
           email_verify_token=NULL,
           email_verify_token_expires_at=NULL,
           auth_session_version=COALESCE(auth_session_version,0)+1
       WHERE email_verify_token = $1 AND email_verify_token_expires_at > NOW()
       RETURNING id, email`,
      [tokenHash]
    );
    if (!result.rows.length) {
      return res.status(400).json({ error: 'Verification link is invalid or has expired.' });
    }
    res.json({ success: true, email: result.rows[0].email });
  } catch (e) {
    console.error('[auth] verify-email error:', e.message);
    res.status(500).json({ error: 'Email verification failed' });
  }
});

// ─── Resend verification email ────────────────────────────────────────────────
router.post('/resend-verification', async (req, res) => {
  try {
    await ensureAuthSchema();
    const email = typeof req.body?.email === 'string'
      ? req.body.email.trim().toLowerCase()
      : '';
    if (!email || !EMAIL_RE.test(email)) {
      return res.status(400).json({ error: 'Valid email required' });
    }
    const existing = await db.query(
      'SELECT id, email, email_verified FROM users WHERE email=$1',
      [email]
    );
    if (existing.rows.length) {
      const user = existing.rows[0];
      if (!user.email_verified) {
        const rawVerifyToken = crypto.randomBytes(32).toString('hex');
        const verifyTokenHash = hashToken(rawVerifyToken);
        const verifyExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
        await db.query(
          'UPDATE users SET email_verify_token=$1, email_verify_token_expires_at=$2 WHERE id=$3',
          [verifyTokenHash, verifyExpires, user.id]
        );
        if (!isEmailConfigured()) {
          console.warn('[auth] SMTP is not configured — verification resend was not sent');
          return res.json({ success: true, delivery: 'requested', emailDelivery: 'not_configured' });
        }
        try {
          await sendVerificationEmail(user.email, rawVerifyToken);
          return res.json({ success: true, delivery: 'requested', emailDelivery: 'sent' });
        } catch (mailErr) {
          console.error('[auth] failed to resend verification email:', mailErr.message);
          return res.json({ success: true, delivery: 'requested', emailDelivery: 'failed' });
        }
      }
    }
    res.json({ success: true, delivery: 'requested', emailDelivery: 'not_needed' });
  } catch (e) {
    console.error('[auth] resend-verification error:', e.message);
    res.status(500).json({ error: 'Failed to resend verification email' });
  }
});

// ─── Login ───────────────────────────────────────────────────────────────────
router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
  if (typeof email !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Email and password must be strings' });
  }
  const normalizedEmail = email.trim().toLowerCase();
  try {
    await ensureAuthSchema();
    const result = await db.query('SELECT * FROM users WHERE email = $1', [normalizedEmail]);
    if (!result.rows.length) return res.status(401).json({ error: 'Invalid credentials' });
    const user = result.rows[0];
    if (user.suspended_at) {
      return res.status(403).json({ error: 'This account has been suspended' });
    }
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });
    if (!user.email_verified) {
      return res.status(403).json({
        error: 'Please verify your email address before signing in.',
        code: 'EMAIL_NOT_VERIFIED',
        verificationRequired: true,
      });
    }
    const { accessToken, refreshToken } = await issueTokens(user);
    // BUG-008 fix: refresh token in HttpOnly cookie only
    setRefreshCookie(res, refreshToken);
    res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
    res.json({
      token: accessToken,
      user: safeUser(user),
      must_change_password: !!user.must_change_password,
    });
  } catch (e) {
    console.error('[auth] login error:', e.message);
    res.status(500).json({ error: 'Login failed' });
  }
});

// ─── Refresh token ────────────────────────────────────────────────────────────
router.post('/refresh', async (req, res) => {
  // BUG-008 fix: read refresh token from HttpOnly cookie, not request body
  const refreshToken = req.cookies?.refreshToken;
  if (!refreshToken) return res.status(400).json({ error: 'Refresh token required' });
  try {
    await ensureAuthSchema();
    // SECURITY FIX (L-09): explicit algorithms allow-list — same rationale
    // as verifyAccessToken() in middleware/auth.js. Refresh tokens are
    // always signed HS256 (see signRefreshToken()).
    const payload = jwt.verify(refreshToken, JWT_REFRESH_SECRET, { algorithms: ['HS256'] });
    const tokenHash = hashToken(refreshToken);
    const rotated = await db.withTransaction(async (client) => {
      const stored = await client.query(
        `SELECT id FROM refresh_tokens
          WHERE user_id=$1 AND token_hash=$2 AND revoked=false AND expires_at>NOW()
          FOR UPDATE`,
        [payload.id, tokenHash]
      );
      if (!stored.rows.length) {
        const err = new Error('Refresh token invalid or expired');
        err.statusCode = 401;
        throw err;
      }
      await client.query('UPDATE refresh_tokens SET revoked=true WHERE id=$1', [stored.rows[0].id]);

      const userRes = await client.query(
        `SELECT id, email, role, email_verified, suspended_at, must_change_password,
                COALESCE((to_jsonb(users)->>'auth_session_version')::integer, 0) AS auth_session_version
           FROM users
          WHERE id=$1`,
        [payload.id]
      );
      if (!userRes.rows.length) {
        const err = new Error('User not found');
        err.statusCode = 401;
        throw err;
      }
      const currentUser = userRes.rows[0];
      if (currentUser.suspended_at) {
        const err = new Error('This account has been suspended');
        err.statusCode = 403;
        throw err;
      }
      if (!currentUser.email_verified) {
        const err = new Error('Email verification required');
        err.statusCode = 403;
        throw err;
      }
      if (
        parseInt(payload.auth_session_version ?? 0, 10)
        !== parseInt(currentUser.auth_session_version, 10)
      ) {
        const err = new Error('Session expired — please sign in again');
        err.statusCode = 401;
        throw err;
      }

      const accessToken = signAccessToken(currentUser);
      const newRefreshToken = signRefreshToken(currentUser);
      const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
      await client.query(
        'INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2,$3)',
        [userRes.rows[0].id, hashToken(newRefreshToken), expiresAt]
      );
      return { accessToken, refreshToken: newRefreshToken };
    });
    // Rotate the cookie with the new refresh token
    setRefreshCookie(res, rotated.refreshToken);
    res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
    res.json({ token: rotated.accessToken });
  } catch (e) {
    if (e.name === 'JsonWebTokenError' || e.name === 'TokenExpiredError') {
      clearRefreshCookie(res);
      return res.status(401).json({ error: 'Refresh token invalid or expired' });
    }
    if (e.statusCode === 401) {
      clearRefreshCookie(res);
      return res.status(401).json({ error: e.message });
    }
    if (e.statusCode === 403) {
      clearRefreshCookie(res);
      return res.status(403).json({ error: e.message, code: 'ACCOUNT_BLOCKED' });
    }
    res.status(500).json({ error: 'Token refresh failed' });
  }
});

// ─── Logout ───────────────────────────────────────────────────────────────────
router.post('/logout', authMiddlewareAllowUnverified, async (req, res) => {
  await ensureAuthSchema();
  // BUG-008 fix: read from HttpOnly cookie, then clear it
  const refreshToken = req.cookies?.refreshToken;
  if (refreshToken) {
    const tokenHash = hashToken(refreshToken);
    await db.query('UPDATE refresh_tokens SET revoked=true WHERE token_hash=$1', [tokenHash]).catch(() => {});
  }
  // FIX: clearCookie must include the same `path` used in setRefreshCookie.
  // Without it the browser sees them as different cookies and never removes the
  // old one — the user appears logged out in-app but the cookie persists and
  // auto-logs them back in on the next page load via the /refresh call.
  clearRefreshCookie(res);
  res.json({ success: true });
});

// ─── Get current user ─────────────────────────────────────────────────────────
router.get('/me', authMiddlewareAllowUnverified, async (req, res) => {
  try {
    await ensureAuthSchema();
    const result = await db.query(
      'SELECT id, email, role, email_verified, must_change_password, created_at FROM users WHERE id=$1',
      [req.user.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(result.rows[0]);
  } catch (e) { res.status(500).json({ error: 'Failed to fetch user' }); }
});

// ─── Forgot password ──────────────────────────────────────────────────────────
// Always returns 200 regardless of whether the email exists — prevents user
// enumeration attacks (attacker cannot tell if an address is registered).
router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;
  if (!email || typeof email !== 'string') {
    return res.status(400).json({ error: 'Valid email required' });
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!EMAIL_RE.test(normalizedEmail)) {
    return res.status(400).json({ error: 'Valid email required' });
  }
  try {
    await ensureAuthSchema();
    const rawToken  = crypto.randomBytes(32).toString('hex');
    // FIX: store only the SHA-256 hash — mirrors the refresh-token pattern.
    // A compromised DB cannot be used to reset accounts via stolen reset tokens.
    const tokenHash = hashToken(rawToken);
    const expires   = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    // Store the token atomically only for a matching account and return its
    // row so we never leak whether the address exists through timing or mail.
    const updateResult = await db.query(
      'UPDATE users SET reset_token=$1, reset_token_expires_at=$2 WHERE email=$3 RETURNING id',
      [tokenHash, expires, normalizedEmail]
    );
    // Send the reset email only when the UPDATE matched a registered address.
    const startedAt = Date.now();
    if (updateResult.rows.length > 0) {
      try {
        await Promise.race([
          sendPasswordReset(normalizedEmail, rawToken),
          new Promise(resolve => setTimeout(resolve, 750)),
        ]);
        console.info(`[auth] password reset email sent to ${email}`);
      } catch (mailErr) {
        // Log but never bubble mail errors to the client — they still get 200.
        console.error(`[auth] failed to send reset email to ${email}:`, mailErr.message);
      }
    } else {
      console.info(`[auth] password reset requested for unknown address ${email} — silently ignored`);
    }
    const elapsed = Date.now() - startedAt;
    if (elapsed < 750) {
      await new Promise(resolve => setTimeout(resolve, 750 - elapsed));
    }
    res.json({ success: true });
  } catch (e) {
    console.error('[auth] forgot-password error:', e.message);
    res.status(500).json({ error: 'Failed to process request' });
  }
});

// ─── Reset password ───────────────────────────────────────────────────────────
router.post('/reset-password', async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) {
    return res.status(400).json({ error: 'Token and new password required' });
  }
  if (typeof token !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Token and password must be strings' });
  }
  if (password.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
  }
  // SECURITY FIX (L-07): same policy as registration — see the comment
  // there and utils/passwordPolicy.js.
  const passwordError = await validatePassword(password);
  if (passwordError) return res.status(400).json({ error: passwordError });
  try {
    // FIX: compare the hash of the supplied token against the stored hash —
    // never store or compare raw tokens (mirrors the refresh-token pattern).
    const tokenHash = hashToken(token);
    const result = await db.query(
      `SELECT id FROM users
       WHERE reset_token = $1
         AND reset_token_expires_at > NOW()`,
      [tokenHash]
    );
    if (!result.rows.length) {
      return res.status(400).json({ error: 'Reset token is invalid or has expired' });
    }
    const salt         = await bcrypt.genSalt(12);
    const password_hash = await bcrypt.hash(password, salt);
    await db.withTransaction(async (client) => {
      const locked = await client.query(
        `SELECT id FROM users
         WHERE reset_token=$1 AND reset_token_expires_at>NOW()
         FOR UPDATE`,
        [tokenHash]
      );
      if (!locked.rows.length) {
        const err = new Error('Reset token is invalid or has expired');
        err.statusCode = 400;
        throw err;
      }
      await client.query(
        'UPDATE refresh_tokens SET revoked=true WHERE user_id=$1',
        [locked.rows[0].id]
      );
      await client.query(
        `UPDATE users
         SET password_hash=$1,
             reset_token=NULL,
             reset_token_expires_at=NULL,
             email_verified=true,
             must_change_password=false,
             auth_session_version=COALESCE(auth_session_version,0)+1
         WHERE id=$2`,
        [password_hash, locked.rows[0].id]
      );
    });
    res.json({ success: true });
  } catch (e) {
    if (e.statusCode === 400) {
      return res.status(400).json({ error: e.message });
    }
    console.error('[auth] reset-password error:', e.message);
    res.status(500).json({ error: 'Password reset failed' });
  }
});

// ─── Change password ────────────────────────────────────────────────────────
router.post('/change-password', authMiddlewareAllowUnverified, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password required' });
  }
  if (typeof currentPassword !== 'string' || typeof newPassword !== 'string') {
    return res.status(400).json({ error: 'Passwords must be strings' });
  }
  if (newPassword.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters` });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({ error: 'New password must be different from the current password' });
  }

  const passwordError = await validatePassword(newPassword);
  if (passwordError) return res.status(400).json({ error: passwordError });

  try {
    await ensureAuthSchema();
    const existing = await db.query(
      `SELECT id, email, password_hash, role, email_verified, must_change_password,
              COALESCE((to_jsonb(users)->>'auth_session_version')::integer, 0) AS auth_session_version
         FROM users
        WHERE id=$1`,
      [req.user.id]
    );
    if (!existing.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = existing.rows[0];
    if (!user.password_hash || !(await bcrypt.compare(currentPassword, user.password_hash))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(newPassword, salt);
    const updated = await db.withTransaction(async (client) => {
      const locked = await client.query(
        `SELECT id FROM users WHERE id=$1 FOR UPDATE`,
        [req.user.id]
      );
      if (!locked.rows.length) {
        const err = new Error('User not found');
        err.statusCode = 404;
        throw err;
      }
      await client.query(
        'UPDATE refresh_tokens SET revoked=true WHERE user_id=$1',
        [req.user.id]
      );
      const result = await client.query(
        `UPDATE users
            SET password_hash=$1,
                must_change_password=false,
                reset_token=NULL,
                reset_token_expires_at=NULL,
                auth_session_version=COALESCE(auth_session_version,0)+1
          WHERE id=$2
          RETURNING id, email, role, email_verified, must_change_password,
                    COALESCE((to_jsonb(users)->>'auth_session_version')::integer, 0) AS auth_session_version,
                    created_at`,
        [passwordHash, req.user.id]
      );
      return result.rows[0];
    });

    const { accessToken, refreshToken } = await issueTokens(updated);
    setRefreshCookie(res, refreshToken);
    res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
    res.json({
      success: true,
      token: accessToken,
      user: safeUser(updated),
      must_change_password: false,
    });
  } catch (e) {
    if (e.statusCode === 404) return res.status(404).json({ error: e.message });
    console.error('[auth] change-password error:', e.message);
    res.status(500).json({ error: 'Password change failed' });
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────
function safeUser(u) {
  return {
    id: u.id,
    email: u.email,
    role: u.role,
    email_verified: !!u.email_verified,
    must_change_password: !!u.must_change_password,
    created_at: u.created_at,
  };
}
function hashToken(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

// BUG-008 fix: centralised helper that always sets the cookie with security flags
function setRefreshCookie(res, token) {
  res.cookie('refreshToken', token, {
    httpOnly : true,                   // not readable by JS
    secure   : process.env.NODE_ENV !== 'development', // HTTPS-only in prod
    sameSite : 'strict',               // no cross-site sends
    maxAge   : 7 * 24 * 60 * 60 * 1000, // 7 days — matches token lifetime
    path     : '/api/auth',            // narrowest path that covers /refresh & /logout
  });
}

function clearRefreshCookie(res) {
  res.clearCookie('refreshToken', {
    httpOnly : true,
    secure   : process.env.NODE_ENV !== 'development',
    sameSite : 'strict',
    path     : '/api/auth',
  });
}

// Ensure refresh_tokens table exists (safety net for DBs that haven't run migrations)
let _refreshTableChecked = false;
async function ensureRefreshTable() {
  if (_refreshTableChecked) return;
  const { rows } = await db.query("SELECT to_regclass('refresh_tokens') AS reg");
  if (!rows[0]?.reg) {
    throw new Error('Refresh-token schema is missing. Run database migrations.');
  }
  _refreshTableChecked = true;
}

// BUG-012 fix: purge revoked and expired refresh tokens on a regular schedule.
// Without this, every login/register/refresh permanently appends a row to
// refresh_tokens — the table grows without bound, causing query slowdowns,
// storage bloat, and murky security forensics.
//
// The interval is registered once at module-load time (not per-request) and
// runs its first sweep after the initial delay so it doesn't block startup.
// Using .catch() ensures a transient DB error cannot crash the server process.
(function scheduleTokenCleanup() {
  const INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours
  setInterval(() => {
    db.query('DELETE FROM refresh_tokens WHERE revoked = true OR expires_at < NOW()')
      .then(r  => { if (r.rowCount > 0) console.info(`[auth] cleanup: removed ${r.rowCount} stale refresh token(s)`); })
      .catch(e => console.error('[auth] cleanup error:', e.message));
  }, INTERVAL_MS).unref(); // .unref() prevents the timer from keeping the process alive during tests
})();

async function issueTokens(user) {
  await ensureRefreshTable();
  const accessToken  = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  const tokenHash    = hashToken(refreshToken);
  const expiresAt    = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  await db.query('INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1,$2,$3)', [user.id, tokenHash, expiresAt]);
  return { accessToken, refreshToken };
}

module.exports = router;
// SECURITY FIX (H-05): exported so routes/oauth.js can share the exact same
// cookie (path/sameSite/secure flags) and token-issuance logic instead of
// maintaining its own copy that silently drifted — see CHANGELOG for the
// "stale cookie after OAuth logout" bug this caused.
module.exports.setRefreshCookie = setRefreshCookie;
module.exports.issueTokens = issueTokens;
module.exports.hashToken = hashToken;
