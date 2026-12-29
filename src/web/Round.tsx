import { type CSSProperties, useEffect, useRef } from "react";
import { type ClosedRound, type DuelView, QUESTION_TIME } from "../protocol";
import { useSecondsLeft } from "./useSecondsLeft";

const LETTERS = "ABCD";

export function Countdown({ topic, endsAt }: { topic: string; endsAt: number }) {
  return (
    <section className="card countdown">
      <p>{topic}</p>
      <strong>{Math.max(1, useSecondsLeft(endsAt))}</strong>
    </section>
  );
}

interface QuestionProps {
  view: DuelView;
  endsAt: number;
  chosen: number | null;
  onAnswer: (option: number) => void;
}

export function Question({ view, endsAt, chosen, onAnswer }: QuestionProps) {
  const options = view.question?.options ?? [];
  const onKey = useRef<(event: KeyboardEvent) => void>(() => {});
  onKey.current = ({ key, repeat }) => {
    const option = Number(key) - 1;
    if (!repeat && chosen === null && option in options) onAnswer(option);
  };
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey.current(event);
    addEventListener("keydown", listener);
    return () => removeEventListener("keydown", listener);
  }, []);

  return (
    <section className="card">
      <TimeBar endsAt={endsAt} />
      <h1>{view.question?.text}</h1>
      <div className="options">
        {options.map((option, index) => (
          <button
            key={option}
            type="button"
            className={`option ${chosen === index ? "chosen" : ""}`}
            disabled={chosen !== null}
            onClick={() => onAnswer(index)}
          >
            <b>{LETTERS[index]}</b>
            {option}
          </button>
        ))}
      </div>
      <p className="hint" role="status">
        {hint(view, chosen)}
      </p>
    </section>
  );
}

function hint({ opponent }: DuelView, chosen: number | null): string {
  if (chosen !== null) return `Answer sent. Waiting for ${opponent?.name}…`;
  if (opponent?.answered) return `${opponent.name} has answered.`;
  return "Press 1–4 or tap.";
}

function TimeBar({ endsAt }: { endsAt: number }) {
  const left = Math.max(0, endsAt - performance.now());
  return (
    <div className="time">
      <i
        key={endsAt}
        style={
          {
            "--from": Math.min(1, left / QUESTION_TIME),
            animationDuration: `${left}ms`,
          } as CSSProperties
        }
      />
      <span role="timer">{useSecondsLeft(endsAt)}</span>
    </div>
  );
}

export function Reveal({ view, endsAt }: { view: DuelView; endsAt: number }) {
  const secondsLeft = useSecondsLeft(endsAt);
  const round = view.closed[view.round];
  return (
    <section className="card">
      {round && <AnsweredQuestion round={round} opponent={view.opponent?.name ?? ""} />}
      <p className="hint">Next question in {secondsLeft}</p>
    </section>
  );
}

export function AnsweredQuestion({ round, opponent }: { round: ClosedRound; opponent: string }) {
  return (
    <>
      <h2>{round.text}</h2>
      <div className="options">
        {round.options.map((option, index) => (
          <div key={option} className={`option ${optionClass(round, index)}`}>
            <b>{index === round.correct ? "✓" : LETTERS[index]}</b>
            {option}
            {round.you?.option === index && <em>You +{round.you.points}</em>}
            {round.opponent?.option === index && (
              <em>
                {opponent} +{round.opponent.points}
              </em>
            )}
          </div>
        ))}
      </div>
      <p className="note">
        {round.note}{" "}
        {round.source && (
          <a href={round.source} target="_blank" rel="noreferrer">
            Source
          </a>
        )}
      </p>
    </>
  );
}

function optionClass(round: ClosedRound, index: number): string {
  if (index === round.correct) return "right";
  return round.you?.option === index ? "wrong" : "faded";
}
