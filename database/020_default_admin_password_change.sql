-- Creates the default administrator and requires its temporary password
-- to be changed immediately after the first successful login.

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS auth_session_version INTEGER NOT NULL DEFAULT 0;

INSERT INTO users (
  email,
  password_hash,
  role,
  email_verified,
  must_change_password
)
VALUES (
  'admin@tfgen.io',
  '$2b$12$Sx3oeciX4g9gmaOAlJ0.xOxy6w3uH5BWAynJx8EYuKBz9xeuq/ciq',
  'admin',
  true,
  true
)
ON CONFLICT (email) DO UPDATE SET
  role='admin',
  email_verified=true,
  must_change_password=
    CASE
      WHEN users.password_hash =
        '$2b$12$Sx3oeciX4g9gmaOAlJ0.xOxy6w3uH5BWAynJx8EYuKBz9xeuq/ciq'
      THEN true
      ELSE users.must_change_password
    END,
  auth_session_version=COALESCE(users.auth_session_version,0)+1;
