CREATE TABLE checkout_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL,
    plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
    stripe_session_id TEXT UNIQUE,
    checkout_url TEXT,
    status TEXT NOT NULL DEFAULT 'creating',
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_checkout_sessions_tenant_idempotency_key
        UNIQUE (tenant_id, idempotency_key),

    CONSTRAINT chk_checkout_sessions_status
        CHECK (status IN ('creating', 'open', 'completed', 'expired', 'failed')),

    CONSTRAINT chk_checkout_sessions_open_details
        CHECK (
            status <> 'open'
            OR (
                stripe_session_id IS NOT NULL
                AND checkout_url IS NOT NULL
                AND expires_at IS NOT NULL
            )
        )
);

CREATE UNIQUE INDEX uq_checkout_sessions_active_tenant
ON checkout_sessions (tenant_id)
WHERE status IN ('creating', 'open');

CREATE INDEX idx_checkout_sessions_plan_id
ON checkout_sessions (plan_id);

CREATE TRIGGER trg_checkout_sessions_updated_at
BEFORE UPDATE ON checkout_sessions
FOR EACH ROW
EXECUTE FUNCTION set_updated_at();

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE checkout_sessions
FROM anon, authenticated;
