ALTER TABLE checkout_sessions
    DROP CONSTRAINT chk_checkout_sessions_status;

ALTER TABLE checkout_sessions
    ADD CONSTRAINT chk_checkout_sessions_status
    CHECK (
        status IN (
            'creating',
            'open',
            'awaiting_activation',
            'completed',
            'expired',
            'failed'
        )
    );

DROP INDEX uq_checkout_sessions_active_tenant;

CREATE UNIQUE INDEX uq_checkout_sessions_active_tenant
ON checkout_sessions (tenant_id)
WHERE status IN (
    'creating',
    'open',
    'awaiting_activation'
);

ALTER TABLE checkout_sessions
    ADD COLUMN processing_claim_id UUID,
    ADD COLUMN processing_claimed_until TIMESTAMPTZ;

ALTER TABLE checkout_sessions
    ADD CONSTRAINT chk_checkout_sessions_claim_pair
    CHECK (
        (processing_claim_id IS NULL AND processing_claimed_until IS NULL)
        OR (processing_claim_id IS NOT NULL AND processing_claimed_until IS NOT NULL)
    );
