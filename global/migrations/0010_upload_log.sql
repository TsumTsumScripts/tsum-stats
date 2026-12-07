-- What the site did not record before: when rounds arrive and what became of
-- each upload, and which rounds an upload still waiting for the hourly job
-- holds (CONTRACT §3.1). Read by the GAP
-- Devkit's Tsum Stats tab; no published figure uses them.

-- One row per UTC hour of receipt and contributor: every upload that got
-- through (a refused one writes nothing), and Tsum Lists stored. Counts add
-- up; the JSON columns are {name: count} and merge by adding.
CREATE TABLE upload_log (
  hour TEXT NOT NULL,                    -- 'YYYY-MM-DDTHH', UTC, when the site took it
  contributor INTEGER NOT NULL,
  uploads INTEGER NOT NULL DEFAULT 0,    -- round uploads (POST /api/v1/rounds with records)
  keyless INTEGER NOT NULL DEFAULT 0,    -- of them, sent with no key (joined first, §2.2.1)
  records INTEGER NOT NULL DEFAULT 0,    -- records sent
  fresh INTEGER NOT NULL DEFAULT 0,      -- rounds new to the site
  changed INTEGER NOT NULL DEFAULT 0,    -- this contributor's rounds sent again with other figures
  unchanged INTEGER NOT NULL DEFAULT 0,
  duplicates INTEGER NOT NULL DEFAULT 0, -- rounds another contributor sent first
  retry INTEGER NOT NULL DEFAULT 0,      -- records named in `retry` (future)
  rejected TEXT NOT NULL DEFAULT '{}',   -- {reason: n}, §1.2
  versions TEXT NOT NULL DEFAULT '{}',   -- {"<script_version>|<build>": n} over the records kept
  hosts TEXT NOT NULL DEFAULT '{}',      -- {host: uploads}: the address each was sent to
  lag_n INTEGER NOT NULL DEFAULT 0,      -- fresh rounds, and how long after their start they arrived (s)
  lag_sum REAL NOT NULL DEFAULT 0,
  lag_max REAL,
  lists INTEGER NOT NULL DEFAULT 0,      -- Tsum Lists stored (new or changed)
  PRIMARY KEY (hour, contributor)
) WITHOUT ROWID;

-- The fresh rounds' keys and when the upload came, so a round can be told
-- apart as still waiting for the fold. Rows from before this have neither.
ALTER TABLE pending ADD COLUMN keys TEXT NOT NULL DEFAULT '[]';
ALTER TABLE pending ADD COLUMN at INTEGER;

-- The hourly job's own record of each run is a state key, run:<ms> (job.ts), which costs it no query.
