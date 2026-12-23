CREATE TABLE subscriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE RESTRICT,
    plan_id UUID NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
    status TEXT NOT NULL,
    stripe_sub_id TEXT UNIQUE,
    current_period_start TIMESTAMPTZ,
    current_period_end TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT chk_subscriptions_status
        CHECK (status IN ('active', 'past_due', 'unpaid', 'canceled')),

    CONSTRAINT chk_subscriptions_period_valid
        CHECK (
            (current_period_start IS NULL AND current_period_end IS NULL)
            OR (
                current_period_start IS NOT NULL
                AND current_period_end IS NOT NULL
                AND current_period_start < current_period_end
            )
        )
);

ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE subscriptions
FROM anon, authenticated;
