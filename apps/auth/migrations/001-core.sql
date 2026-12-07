CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE auth.accounts (
  id text PRIMARY KEY,
  ns text CHECK (ns IS NULL OR (length(ns) BETWEEN 1 AND 128 AND ns ~ '^[a-zA-Z0-9][a-zA-Z0-9._:-]*$')),
  username text, phone text, email text,
  active boolean NOT NULL DEFAULT true,
  password_hash text NOT NULL,
  password_algorithm text NOT NULL CHECK (password_algorithm IN ('scrypt', 'legacy-md5')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), deleted_at timestamptz,
  CHECK (username IS NOT NULL OR phone IS NOT NULL OR email IS NOT NULL)
);
-- Empty ns is forbidden: coalesce gives NULL one stable uniqueness scope.
-- Optional identifiers are indexed only when present, so many phone-less accounts remain valid.
CREATE UNIQUE INDEX accounts_username ON auth.accounts ((coalesce(ns, '')), username) WHERE username IS NOT NULL;
CREATE UNIQUE INDEX accounts_phone ON auth.accounts ((coalesce(ns, '')), phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX accounts_email ON auth.accounts ((coalesce(ns, '')), email) WHERE email IS NOT NULL;
CREATE INDEX accounts_list ON auth.accounts ((coalesce(ns, '')), created_at, id) WHERE deleted_at IS NULL;
CREATE TABLE auth.sessions (
  id text PRIMARY KEY, account_id text NOT NULL REFERENCES auth.accounts(id) ON DELETE CASCADE,
  refresh_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account ON auth.sessions (account_id);
CREATE TABLE auth.idempotency (
  ns_key text NOT NULL, key text NOT NULL, fingerprint text NOT NULL,
  account_id text NOT NULL REFERENCES auth.accounts(id), expires_at timestamptz NOT NULL,
  PRIMARY KEY (ns_key, key)
);
CREATE TABLE auth.failures (
  key text PRIMARY KEY, attempts integer NOT NULL, expires_at timestamptz NOT NULL
);
CREATE TABLE auth.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ns text, event text NOT NULL, account_id text, session_id text,
  request_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_created ON auth.audit (created_at);
