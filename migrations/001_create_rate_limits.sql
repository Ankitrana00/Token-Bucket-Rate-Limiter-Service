-- Migration: Create rate_limits table

CREATE TABLE IF NOT EXISTS rate_limits (
    client_key TEXT PRIMARY KEY,
    tokens NUMERIC NOT NULL,
    max_tokens NUMERIC NOT NULL DEFAULT 10,
    refill_rate NUMERIC NOT NULL DEFAULT 5, -- tokens per second
    last_refill TIMESTAMPTZ NOT NULL DEFAULT now()
);
