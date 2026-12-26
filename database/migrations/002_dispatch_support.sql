CREATE TABLE IF NOT EXISTS dispatch_offers (
 id UUID PRIMARY KEY, order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 rider_id UUID NOT NULL REFERENCES riders(id), status VARCHAR(20) NOT NULL DEFAULT 'pending'
 CHECK(status IN ('pending','accepted','expired','declined')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, responded_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_dispatch_offer_active_order ON dispatch_offers(order_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_dispatch_offer_rider_pending ON dispatch_offers(rider_id,expires_at) WHERE status='pending';
CREATE TABLE IF NOT EXISTS support_tickets (
 id UUID PRIMARY KEY, order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
 delay_type VARCHAR(32) NOT NULL, notes JSONB NOT NULL DEFAULT '{}'::jsonb,
 created_by UUID REFERENCES app_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 resolved_at TIMESTAMPTZ, resolution_notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_support_tickets_created ON support_tickets(created_at DESC);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS ready_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
ALTER TABLE idempotency_keys ADD COLUMN IF NOT EXISTS request_hash CHAR(64);
