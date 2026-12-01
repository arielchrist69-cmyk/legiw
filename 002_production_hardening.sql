-- REPLYDESK PostgreSQL Production Hardening Migration (v002)
-- Adds atomic ticket sequence counters, unique constraints, shared rate limiting,
-- missing indexes, and financial history preservation on user deletion.

-- 1. Atomic per-company ticket reference sequence & uniqueness
ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS ticket_seq INTEGER NOT NULL DEFAULT 0;

UPDATE companies c
SET ticket_seq = GREATEST(
  c.ticket_seq,
  COALESCE((
    SELECT MAX(
      CASE
        WHEN substring(t.reference FROM '-([0-9]+)$') ~ '^[0-9]{1,7}$'
        THEN GREATEST(substring(t.reference FROM '-([0-9]+)$')::int - 1000, 0)
        ELSE 0
      END
    )
    FROM tickets t
    WHERE t.company_id = c.id
  ), 0),
  COALESCE((SELECT COUNT(*)::int FROM tickets t WHERE t.company_id = c.id), 0)
);

-- Safely resolve any legacy duplicate (company_id, reference) before adding UNIQUE index
WITH ranked_tickets AS (
  SELECT id, company_id, reference,
         ROW_NUMBER() OVER (PARTITION BY company_id, reference ORDER BY created_at ASC, id ASC) AS rn
  FROM tickets
)
UPDATE tickets t
SET reference = t.reference || '-DUP-' || rt.rn || '-' || SUBSTRING(MD5(t.id) FROM 1 FOR 6)
FROM ranked_tickets rt
WHERE t.id = rt.id AND rt.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_company_reference_unique
  ON tickets(company_id, reference);

-- 2. Case-insensitive email uniqueness for users & unique company slug
-- Never auto-delete users: fail explicitly with diagnostic list if case-insensitive email duplicates exist
DO $$
DECLARE
  duplicate_emails TEXT;
BEGIN
  SELECT string_agg(LOWER(email) || ' (x' || cnt::text || ')', ', ')
  INTO duplicate_emails
  FROM (
    SELECT LOWER(email) AS email_lower, COUNT(*) AS cnt, MIN(email) AS email
    FROM users
    GROUP BY LOWER(email)
    HAVING COUNT(*) > 1
  ) dup;

  IF duplicate_emails IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 002 bloquée : doublons d''emails détectés sur users (LOWER(email)) : %. Résolvez manuellement ces comptes sans suppression automatique avant de relancer.', duplicate_emails;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower_unique
  ON users(LOWER(email));

WITH ranked_slugs AS (
  SELECT id, slug,
         ROW_NUMBER() OVER (PARTITION BY slug ORDER BY created_at ASC, id ASC) AS rn
  FROM companies
)
UPDATE companies c
SET slug = c.slug || '-' || rs.rn || '-' || SUBSTRING(MD5(c.id) FROM 1 FOR 4)
FROM ranked_slugs rs
WHERE c.id = rs.id AND rs.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_companies_slug_unique
  ON companies(slug);

-- 3. Shared multi-instance PostgreSQL rate limiting store
CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  window_start TIMESTAMPTZ NOT NULL,
  count INTEGER NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_expires_at
  ON rate_limits(expires_at);

-- 4. Operational indexes for client counts and SasPay session lookups
CREATE INDEX IF NOT EXISTS idx_conversations_client
  ON conversations(client_id);

CREATE INDEX IF NOT EXISTS idx_tickets_client
  ON tickets(client_id);

CREATE INDEX IF NOT EXISTS idx_saspay_checkout_session
  ON saspay_transactions(checkout_session_id)
  WHERE checkout_session_id <> '';

-- 5. Preserve company financial records when an initiating admin user is deleted
ALTER TABLE saspay_transactions
  ALTER COLUMN user_id DROP NOT NULL;

DO $$
DECLARE
  fk_name TEXT;
BEGIN
  SELECT tc.constraint_name INTO fk_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu
    ON tc.constraint_name = kcu.constraint_name
   AND tc.table_schema = kcu.table_schema
  WHERE tc.table_schema = 'public'
    AND tc.table_name = 'saspay_transactions'
    AND tc.constraint_type = 'FOREIGN KEY'
    AND kcu.column_name = 'user_id'
  LIMIT 1;

  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE saspay_transactions DROP CONSTRAINT %I', fk_name);
  END IF;
END $$;

ALTER TABLE saspay_transactions
  ADD CONSTRAINT saspay_transactions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE subscriptions
  ALTER COLUMN user_id DROP NOT NULL;

DO $$
DECLARE
  fk_name TEXT;
BEGIN
  SELECT tc.constraint_name INTO fk_name
  FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu
    ON tc.constraint_name = kcu.constraint_name
   AND tc.table_schema = kcu.table_schema
  WHERE tc.table_schema = 'public'
    AND tc.table_name = 'subscriptions'
    AND tc.constraint_type = 'FOREIGN KEY'
    AND kcu.column_name = 'user_id'
  LIMIT 1;

  IF fk_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE subscriptions DROP CONSTRAINT %I', fk_name);
  END IF;
END $$;

ALTER TABLE subscriptions
  ADD CONSTRAINT subscriptions_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
