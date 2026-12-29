CREATE TABLE results (
  duel_id     TEXT NOT NULL,
  player_id   TEXT NOT NULL,
  name        TEXT NOT NULL,
  outcome     TEXT NOT NULL CHECK (outcome IN ('won', 'lost', 'draw')),
  points      INTEGER NOT NULL,
  finished_at INTEGER NOT NULL,
  PRIMARY KEY (duel_id, player_id)
) WITHOUT ROWID;

CREATE INDEX results_by_time ON results (finished_at);
