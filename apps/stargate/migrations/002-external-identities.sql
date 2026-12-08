-- Only trusted application servers may assert a verified provider identity.
CREATE TABLE auth.external_identities (
  ns_key text NOT NULL,
  provider text NOT NULL CHECK (provider IN ('github', 'google', 'wechat')),
  client_id text NOT NULL,
  subject text NOT NULL,
  account_id text NOT NULL REFERENCES auth.accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns_key, provider, client_id, subject)
);
CREATE INDEX external_identities_account ON auth.external_identities(account_id);
