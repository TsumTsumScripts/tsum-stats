-- A call for a re-upload aimed at one contributor (CONTRACT §2.5 resend). The
-- number a contributor is told is state `resend` plus this, so it only goes up.
ALTER TABLE contributors ADD COLUMN resend INTEGER NOT NULL DEFAULT 0;
