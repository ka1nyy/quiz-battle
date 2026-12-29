import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { CLOSE, type DuelView, type PlayerView } from "../protocol";
import { NameField, useName } from "./NameField";
import { Result } from "./Result";
import { Countdown, Question, Reveal } from "./Round";
import { useDuel } from "./useDuel";
import { useSecondsLeft } from "./useSecondsLeft";

const CLOSED: Record<number, string> = {
  [CLOSE.replaced]: "This duel is open in another tab.",
  [CLOSE.full]: "This duel already has two players.",
  [CLOSE.gone]: "This duel does not exist any more.",
};

export function Duel({ id }: { id: string }) {
  const { state, online, pick, send, answer } = useDuel(id);

  if (state.status === "connecting") return <Notice>Connecting…</Notice>;
  if (state.status === "closed") {
    return (
      <Notice>
        <p>{CLOSED[state.code]}</p>
        <a href="/">Create a new one</a>
      </Notice>
    );
  }
  if (state.status === "invited") {
    const { host, topic } = state.invitation;
    return <Join host={host} topic={topic} onJoin={(name) => send({ type: "join", name })} />;
  }

  const { view, endsAt } = state;
  const chosen = view.yourAnswer ?? (pick?.round === view.round ? pick.option : null);
  return (
    <main className="duel">
      <Scoreboard view={view} />
      {!online && <p className="banner">Connection lost. Reconnecting…</p>}
      {view.phase === "waiting" && <Lobby view={view} onStart={() => send({ type: "start" })} />}
      {view.phase === "countdown" && <Countdown topic={view.topic} endsAt={endsAt} />}
      {view.phase === "question" && (
        <Question
          view={view}
          endsAt={endsAt}
          chosen={chosen}
          onAnswer={(option) => answer(view.round, option)}
        />
      )}
      {view.phase === "reveal" && <Reveal view={view} endsAt={endsAt} />}
      {view.phase === "finished" && (
        <Result view={view} onRematch={() => send({ type: "rematch" })} />
      )}
      {view.phase !== "waiting" && view.phase !== "finished" && (
        <button
          type="button"
          className="quiet"
          onClick={() => confirm("Give up this duel?") && send({ type: "leave" })}
        >
          Give up
        </button>
      )}
    </main>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return <main className="card notice">{children}</main>;
}

function Join(props: { host: string; topic: string; onJoin: (name: string) => void }) {
  const { name, setName, rememberName } = useName();
  function submit(event: FormEvent) {
    event.preventDefault();
    rememberName();
    props.onJoin(name);
  }
  return (
    <form className="card notice" onSubmit={submit}>
      <h1>{props.host} challenges you</h1>
      <p>{props.topic}: five questions, and the faster right answer earns more.</p>
      <NameField name={name} onChange={setName} />
      <button type="submit" className="primary">
        Join the duel
      </button>
    </form>
  );
}

function Lobby({ view, onStart }: { view: DuelView; onStart: () => void }) {
  const [copied, setCopied] = useState<"no" | "yes" | "refused">("no");
  const link = useRef<HTMLInputElement>(null);
  const opponentReady = view.opponent !== null && view.opponent.forfeitsIn === null;

  async function copy() {
    try {
      await navigator.clipboard.writeText(location.href);
      setCopied("yes");
    } catch {
      // The browser may refuse, in a frame for example. A selected link can still be copied.
      link.current?.focus();
      setCopied("refused");
    }
  }

  if (!view.isHost) {
    return <section className="card notice">Waiting for {view.opponent?.name} to start…</section>;
  }
  return (
    <section className="card notice">
      {opponentReady ? (
        <h1>{view.opponent?.name} is here</h1>
      ) : (
        <>
          <h1>Send this link to a friend</h1>
          <input
            ref={link}
            readOnly
            value={location.href}
            aria-label="Link to the duel"
            onFocus={(event) => event.target.select()}
          />
          {/* Browsers offer the clipboard only over HTTPS and on localhost. */}
          {navigator.clipboard && (
            <button type="button" onClick={copy}>
              {{ no: "Copy the link", yes: "Copied", refused: "Selected, copy it by hand" }[copied]}
            </button>
          )}
        </>
      )}
      <button type="button" className="primary" disabled={!opponentReady} onClick={onStart}>
        {opponentReady ? "Start" : "Waiting for a friend…"}
      </button>
    </section>
  );
}

function Scoreboard({ view }: { view: DuelView }) {
  const inPlay = view.phase !== "waiting" && view.phase !== "finished";
  return (
    <header className="scoreboard">
      <Player player={view.you} inPlay={inPlay} />
      <span className="versus">{view.round >= 0 ? `${view.round + 1}/${view.rounds}` : "VS"}</span>
      {view.opponent ? (
        <Player player={view.opponent} inPlay={inPlay} />
      ) : (
        <div className="player">?</div>
      )}
    </header>
  );
}

function Player({ player, inPlay }: { player: PlayerView; inPlay: boolean }) {
  return (
    <div className="player">
      <strong>{player.name}</strong>
      <output>{player.score}</output>
      {player.forfeitsIn !== null &&
        (inPlay ? <Forfeit forfeitsIn={player.forfeitsIn} /> : <small>offline</small>)}
    </div>
  );
}

function Forfeit({ forfeitsIn }: { forfeitsIn: number }) {
  // Set on the first render too, or it would show 0 s until the effect runs.
  const [endsAt, setEndsAt] = useState(() => performance.now() + forfeitsIn);
  useEffect(() => setEndsAt(performance.now() + forfeitsIn), [forfeitsIn]);
  return <small role="status">offline, loses in {useSecondsLeft(endsAt)} s</small>;
}
