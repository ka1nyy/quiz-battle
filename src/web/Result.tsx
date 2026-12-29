import type { DuelView } from "../protocol";
import { AnsweredQuestion } from "./Round";

export function Result({ view, onRematch }: { view: DuelView; onRematch: () => void }) {
  const opponent = view.opponent?.name ?? "";
  return (
    <>
      <section className={`card notice ${view.result?.outcome}`}>
        <h1>{title(view, opponent)}</h1>
        <p>{explanation(view, opponent)}</p>
        <Rematch view={view} opponent={opponent} onRematch={onRematch} />
        <a href="/">Another topic</a>
      </section>
      {view.closed.map((round) => (
        <section key={round.text} className="card">
          <AnsweredQuestion round={round} opponent={opponent} />
        </section>
      ))}
    </>
  );
}

function Rematch({
  view: { rematch },
  opponent,
  onRematch,
}: {
  view: DuelView;
  opponent: string;
  onRematch: () => void;
}) {
  if (!rematch) {
    return (
      <button type="button" className="primary" onClick={onRematch}>
        Rematch
      </button>
    );
  }
  return (
    <a className="primary" href={`/duel/${rematch.id}`}>
      {rematch.byYou ? `Go to the rematch, ${opponent} is invited` : `${opponent} wants a rematch`}
    </a>
  );
}

function title({ result }: DuelView, opponent: string): string {
  switch (result?.outcome) {
    case "won":
      return "You won!";
    case "lost":
      return `${opponent} won`;
    case "draw":
      return "It is a draw";
    default:
      return "Nobody won";
  }
}

function explanation({ result, you, opponent: rival }: DuelView, opponent: string): string {
  const score = `${you.score} : ${rival?.score ?? 0}`;
  switch (result?.reason) {
    case "left":
      return result.outcome === "won" ? `${opponent} gave up. ${score}` : `You gave up. ${score}`;
    case "disconnected":
      return result.outcome === "won"
        ? `${opponent} did not come back in time. ${score}`
        : `You were away for too long. ${score}`;
    case "abandoned":
      return "Both players lost the connection, so this duel does not count.";
    default:
      return score;
  }
}
