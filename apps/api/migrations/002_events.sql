CREATE TABLE events (
  id TEXT PRIMARY KEY,
  organizer_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  starts_at TIMESTAMPTZ NOT NULL,
  location TEXT NOT NULL,
  capacity INTEGER NOT NULL CONSTRAINT events_capacity_chk CHECK (capacity >= 1),
  price_cents INTEGER NOT NULL CONSTRAINT events_price_chk CHECK (price_cents > 0),
  status TEXT NOT NULL DEFAULT 'draft' CONSTRAINT events_status_chk CHECK (status IN ('draft', 'published', 'cancelled')),
  cancelled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_events_organizer ON events (organizer_id, created_at DESC);
CREATE INDEX idx_events_status_starts_at ON events (status, starts_at);
