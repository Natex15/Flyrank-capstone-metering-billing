CREATE TABLE webhook_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE RESTRICT,
    stripe_event_id TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    payload JSONB NOT NULL,
    processed_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    error_message TEXT,
    last_attempt_at TIMESTAMPTZ,
    next_attempt_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_webhook_events_status
        CHECK (status IN ('pending', 'processing', 'processed', 'failed')),

    CONSTRAINT chk_webhook_events_attempts
        CHECK (attempts <= 3),

    CONSTRAINT chk_webhook_events_processed_at
        CHECK (
            (status = 'processed' AND processed_at IS NOT NULL)
            OR (status <> 'processed' AND processed_at IS NULL)
        )
);

ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE webhook_events
FROM anon, authenticated;
