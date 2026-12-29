/** Turns two stored versions of a duel into the lines of the server log on the demo page. */

import type { Duel } from "../../src/worker/duel";
import { GRACE } from "../../src/worker/duel";

const LETTERS = "ABCD";

export function describeChange(before: Duel | undefined, after: Duel | undefined): string[] {
  if (!before && after)
    return [`room created: ${after.topic}, hosted by ${after.players[0]?.name}`];
  if (before && !after) return ["room deleted, nothing of it is left"];
  if (!before || !after) return [];

  const lines: string[] = [];
  const inPlay = after.phase !== "waiting" && after.phase !== "finished";
  for (const player of after.players) {
    const old = before.players.find(({ id }) => id === player.id);
    if (!old) {
      lines.push(`${player.name} took the second seat`);
      continue;
    }
    if (old.absentSince === null && player.absentSince !== null) {
      lines.push(
        inPlay
          ? `${player.name} is away and loses in ${GRACE / 1000} s unless back`
          : `${player.name} is away`,
      );
    }
    if (old.absentSince !== null && player.absentSince === null) {
      lines.push(`${player.name} ${inPlay ? "is back" : "is here"}`);
    }
    // Which option and how many points stay hidden until the round closes, as on the phones.
    if (answered(old) < answered(player)) lines.push(`${player.name} answered`);
  }
  for (const old of before.players) {
    if (!after.players.some(({ id }) => id === old.id)) lines.push(`${old.name} left the lobby`);
  }

  const roundClosed =
    after.round >= 0 &&
    before.phase === "question" &&
    (after.phase !== "question" || after.round !== before.round);
  if (roundClosed) lines.push(`round ${before.round + 1} closed: ${picks(after, before.round)}`);
  if (after.phase !== before.phase || after.round !== before.round) {
    const line = phaseLine(after);
    if (line) lines.push(line);
  }
  if (!before.saved && after.saved) lines.push("result copied to the database");
  if (!before.rematch && after.rematch) {
    const host = after.players.find(({ id }) => id === after.rematch?.host);
    lines.push(`${host?.name} asked for a rematch, a new room is ready`);
  }
  return lines;
}

const answered = ({ answers }: Duel["players"][number]) => answers.filter(Boolean).length;

function picks(duel: Duel, round: number): string {
  const correct = duel.questions[round]?.correct ?? -1;
  return duel.players
    .map(({ name, answers }) => {
      const answer = answers[round];
      if (!answer) return `${name} no answer`;
      const verdict = answer.option === correct ? `right, +${answer.points}` : "wrong";
      return `${name} ${LETTERS[answer.option]} ${verdict}`;
    })
    .join("; ");
}

function phaseLine(duel: Duel): string | null {
  switch (duel.phase) {
    case "countdown":
      return "the duel starts in 3 s";
    case "question":
      return `question ${duel.round + 1} of ${duel.questions.length} is open for 20 s`;
    case "finished":
      return resultLine(duel);
    default:
      return null;
  }
}

function resultLine({ result, players }: Duel): string {
  if (!result) return "the duel is over";
  const winner = players.find(({ id }) => id === result.winner)?.name;
  switch (result.reason) {
    case "abandoned":
      return "both players are gone, the duel does not count";
    case "left":
      return `${winner} wins, the other player gave up`;
    case "disconnected":
      return `${winner} wins, the other player did not come back in time`;
    default:
      return winner ? `${winner} wins on points` : "a draw on points";
  }
}
