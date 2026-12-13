-- Session revalidation and legacy-account verification hardening.
-- Adds a server-side account session version so role, suspension, password,
-- deletion, and email verification changes invalidate existing access/refresh
-- sessions rather than trusting stale JWT claims until expiry.

DO $$
BEGIN
  ALTER TABLE users
    ADD COLUMN IF NOT EXISTS auth_session_version INTEGER NOT NULL DEFAULT 0;
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Skipping auth_session_version column: insufficient privilege';
END
$$;

-- Revoke elevated privileges from accounts that could have been self-promoted
-- by the old public password/OAuth registration implementation.
UPDATE users
SET role='user',
    auth_session_version=COALESCE(auth_session_version,0)+1
WHERE role='admin'
  AND email <> 'admin@tfgen.io'
  AND (email_verified=false OR oauth_provider IS NOT NULL);

-- Operator-created password admins and demo/admin accounts should remain
-- verified after the migration; ordinary password accounts are re-verified below.
UPDATE users
SET email_verified=true
WHERE role='admin';

-- Existing password accounts were previously blanket-verified by migration
-- 012. They must now prove ownership through email verification or reset.
UPDATE users
SET email_verified = false
WHERE oauth_provider IS NULL
  AND password_hash IS NOT NULL
  AND btrim(password_hash) <> ''
  AND email_verified = true
  AND email NOT IN ('admin@tfgen.io', 'demo@tfgen.io');

CREATE INDEX IF NOT EXISTS idx_users_auth_session_version
  ON users(auth_session_version);
