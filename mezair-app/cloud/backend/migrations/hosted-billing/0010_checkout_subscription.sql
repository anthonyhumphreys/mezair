-- A completed personal checkout still blocks new sessions until its mirror arrives.
ALTER TABLE checkout_sessions ADD COLUMN stripe_subscription_id TEXT;
