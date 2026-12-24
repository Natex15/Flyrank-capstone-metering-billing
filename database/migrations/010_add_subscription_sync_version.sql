ALTER TABLE subscriptions
    ADD COLUMN sync_version BIGINT NOT NULL DEFAULT 0;

ALTER TABLE subscriptions
    ADD CONSTRAINT chk_subscriptions_sync_version_nonnegative
    CHECK (sync_version >= 0);
