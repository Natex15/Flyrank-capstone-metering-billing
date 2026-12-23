CREATE TABLE usage_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL,
    api_calls INTEGER NOT NULL DEFAULT 1 CHECK (api_calls = 1),
    input_tokens INTEGER NOT NULL CHECK (input_tokens >= 0),
    cached_input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL CHECK (output_tokens >= 0),
    reasoning_tokens INTEGER NOT NULL,
    response_body JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT uq_usage_events_tenant_idempotency_key
        UNIQUE (tenant_id, idempotency_key),

    CONSTRAINT chk_usage_events_cached_input_tokens
        CHECK (cached_input_tokens >= 0 AND input_tokens >= cached_input_tokens),

    CONSTRAINT chk_usage_events_reasoning_tokens
        CHECK (reasoning_tokens >= 0 AND output_tokens >= reasoning_tokens)
);

ALTER TABLE usage_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE usage_events
FROM anon, authenticated;
