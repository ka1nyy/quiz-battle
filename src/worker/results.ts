import type { HomeData } from "../protocol";
import { type Duel, outcomeFor, score } from "./duel";

const LEADERBOARD_DAYS = 30;

/** Safe to repeat: a retry after a lost reply finds the rows already there. */
export async function saveResult(db: D1Database, duelId: string, duel: Duel): Promise<void> {
  const { result } = duel;
  if (!result) throw new Error("the duel is not over");
  const insert = db.prepare(
    `INSERT OR IGNORE INTO results (duel_id, player_id, name, outcome, points, finished_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const now = Date.now();
  await db.batch(
    duel.players.map((player) =>
      insert.bind(
        duelId,
        player.id,
        player.name,
        outcomeFor(result, player.id),
        score(duel, player),
        now,
      ),
    ),
  );
}

export async function leaderboard(db: D1Database): Promise<HomeData["leaders"]> {
  // In SQLite a plain column next to max() comes from the row that holds the maximum,
  // so `name` is the latest one the player used.
  const { results } = await db
    .prepare(
      `SELECT name, max(finished_at) AS last_played, count(*) AS duels,
              sum(outcome = 'won') AS wins, sum(points) AS points
         FROM results WHERE finished_at > ?
        GROUP BY player_id ORDER BY wins DESC, points DESC LIMIT 10`,
    )
    .bind(Date.now() - LEADERBOARD_DAYS * 86_400_000)
    .all<HomeData["leaders"][number]>();
  return results.map(({ name, wins, duels, points }) => ({ name, wins, duels, points }));
}
