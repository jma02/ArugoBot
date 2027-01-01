-- A virtual is a solo challenge, sharing the same per-server lock and rating ledger.
-- Freeze the lineup and clock so a catalog refresh cannot change a running round.
ALTER TABLE challenges ADD COLUMN virtual_round TEXT;
ALTER TABLE participants ADD COLUMN round_solves TEXT;
ALTER TABLE participants ADD COLUMN round_scan TEXT;

-- The original accepted-problem cache cannot identify a zero-solve participation.
ALTER TABLE cf_accounts ADD COLUMN includes_contests INTEGER NOT NULL DEFAULT 0;
CREATE TABLE cf_contests (
    handle TEXT NOT NULL COLLATE NOCASE REFERENCES cf_accounts(handle) ON DELETE CASCADE,
    contest_id INTEGER NOT NULL,
    PRIMARY KEY (handle, contest_id)
);
