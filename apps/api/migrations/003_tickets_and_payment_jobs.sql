CREATE TABLE tickets (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL CONSTRAINT tickets_event_fk REFERENCES events(id),
  user_id TEXT CONSTRAINT tickets_user_fk REFERENCES users(id),
  buyer_email TEXT NOT NULL,
  code TEXT NOT NULL CONSTRAINT tickets_code_key UNIQUE,
  price_cents INTEGER NOT NULL CONSTRAINT tickets_price_chk CHECK (price_cents > 0),
  status TEXT NOT NULL DEFAULT 'pending' CONSTRAINT tickets_status_chk CHECK (
    status IN ('pending', 'confirmed', 'declined', 'cancelled', 'refunded')
  ),
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_tickets_event_status ON tickets (event_id, status);
CREATE INDEX idx_tickets_user_created ON tickets (user_id, created_at DESC) WHERE user_id IS NOT NULL;

CREATE TABLE payment_jobs (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL CONSTRAINT payment_jobs_ticket_fk REFERENCES tickets(id) ON DELETE CASCADE
    CONSTRAINT payment_jobs_ticket_key UNIQUE,
  outcome TEXT NOT NULL CONSTRAINT payment_jobs_outcome_chk CHECK (outcome IN ('confirmed', 'declined')),
  card_last4 TEXT CONSTRAINT payment_jobs_last4_chk CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  run_at TIMESTAMPTZ NOT NULL,
  done_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_payment_jobs_due ON payment_jobs (run_at) WHERE done_at IS NULL;
