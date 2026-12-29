/** The demo page: two phones, the room between them, and buttons that break the network. */
import { type ReactNode, StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ServerMessage } from "../src/protocol";
import { topicList } from "../src/worker/questions";
import { Bot } from "./bot";
import type { DemoWindow } from "./host";
import { Cloud, type LogEntry } from "./runtime/cloud";
import { Phone } from "./runtime/phone";
import { serveOtherTabs } from "./runtime/tabs";
import "./demo.css";

type Side = "you" | "rival";
type Mode = "bot" | "friend";

const RIVAL = "Aigerim";
const SKEW = (3 * 60 + 17) * 60_000;
const LOG_LIMIT = 300;
const TOPICS = topicList();

const cloud = new Cloud();
const phones: Record<Side, Phone> = {
  you: new Phone(crypto.randomUUID(), "your phone", cloud),
  rival: new Phone(crypto.randomUUID(), `${RIVAL}'s phone`, cloud),
};
serveOtherTabs(cloud);
let started = false;

const EXPECT = {
  cut: "Nothing gets through now, and neither side is told. The phone gives up on the silence after 10 s and keeps trying to reconnect. The room notices within 15 s and gives 20 s more to come back.",
  uncut:
    "The line is back. The next reconnect gets through, and the phone gets the whole duel in one message.",
  drop: "Both ends saw the connection close. The phone reconnects in a second and is back in the same round with the same time left.",
  close:
    "The page sent a close frame, so the room starts the 20 s countdown at once. Open the app again to come back.",
  open: "A fresh page, a new socket, the same player. It is back where the duel is now.",
  clock:
    "This phone's clock is now 3 h 17 min ahead. The timer does not care: the server sends time left, not an end time, and the page counts with performance.now().",
  unclock: "The clock is right again. Nothing else changed.",
  twice:
    "The new tab is the same player, so the room closes the older socket with code 4000 and this phone steps aside. Close and open the app here to take the duel back.",
  double:
    "Two different answers left this phone in the same millisecond. The room takes events one at a time: the first counts, and the second finds the round already answered.",
  noQuestion: "Wait for an open question you have not answered yet.",
} as const;

const phoneLink = (duelId: string) => new URL(`phone.html?duel=${duelId}`, location.href).href;

function Demo() {
  const [duels, setDuels] = useState<Record<Side, string>>({ you: "", rival: "" });
  const [loads, setLoads] = useState<Record<Side, number>>({ you: 0, rival: 0 });
  const [closed, setClosed] = useState<Record<Side, boolean>>({ you: false, rival: false });
  const [cut, setCut] = useState<Record<Side, boolean>>({ you: false, rival: false });
  const [skew, setSkew] = useState<Record<Side, number>>({ you: 0, rival: 0 });
  const [expect, setExpect] = useState<Record<Side, string>>({ you: "", rival: "" });
  const [narrow, setNarrow] = useState(true);
  const [topic, setTopic] = useState(TOPICS[0]?.id ?? "");
  const [mode, setMode] = useState<Mode>("bot");
  const [playing, setPlaying] = useState<Mode>("bot");
  const [log, setLog] = useState<LogEntry[]>([]);
  const duelsRef = useRef(duels);
  duelsRef.current = duels;
  const choice = useRef({ topic, mode });
  choice.current = { topic, mode };
  const lastView = useRef<ServerMessage | null>(null);
  const bot = useRef<Bot | null>(null);

  const open = useCallback((side: Side, duelId: string) => {
    phones[side].shutDown();
    setDuels((now) => ({ ...now, [side]: duelId }));
    setLoads((now) => ({ ...now, [side]: now[side] + 1 }));
  }, []);

  const newDuel = useCallback(async () => {
    const { topic, mode } = choice.current;
    bot.current?.stop();
    setPlaying(mode);
    setClosed({ you: false, rival: false });
    if (mode === "bot") {
      const id = await cloud.createDuel(topic, { id: phones.rival.playerId, name: RIVAL });
      open("rival", id);
      open("you", id);
    } else {
      // The name the client remembers from its last join, as on the real site.
      const name = localStorage.getItem("name")?.trim() || "Max";
      const id = await cloud.createDuel(topic, { id: phones.you.playerId, name });
      open("rival", "");
      open("you", id);
    }
  }, [open]);

  useEffect(() => {
    cloud.onLog = (entry) => setLog((now) => [...now.slice(1 - LOG_LIMIT), entry]);
    phones.you.onMessage = (data) => {
      if (data !== "pong") lastView.current = JSON.parse(data);
    };
    bot.current = new Bot(
      phones.rival,
      RIVAL,
      cloud,
      () => duelsRef.current.rival,
      (id) => open("rival", id),
    );
    (window as DemoWindow).quizDemo = {
      phone: (name) => (name === "you" || name === "rival" ? phones[name] : undefined),
      navigate: (name, path) => {
        const duelId = path.match(/^\/duel\/([0-9a-f]{64})$/)?.[1];
        if (duelId) open(name === "rival" ? "rival" : "you", duelId);
        else void newDuel();
      },
    };
    // Effects run twice in development, and the first duel must be made once.
    if (!started) void newDuel();
    started = true;
  }, [newDuel, open]);

  function toggleCut(side: Side) {
    phones[side].line.cut = !cut[side];
    setCut({ ...cut, [side]: !cut[side] });
    setExpect({ ...expect, [side]: cut[side] ? EXPECT.uncut : EXPECT.cut });
  }

  function toggleClosed(side: Side) {
    if (!closed[side]) phones[side].shutDown();
    setClosed({ ...closed, [side]: !closed[side] });
    setExpect({ ...expect, [side]: closed[side] ? EXPECT.open : EXPECT.close });
  }

  function toggleClock(side: Side) {
    setSkew({ ...skew, [side]: skew[side] ? 0 : SKEW });
    setExpect({ ...expect, [side]: skew[side] ? EXPECT.unclock : EXPECT.clock });
  }

  function drop(side: Side) {
    phones[side].drop();
    setExpect({ ...expect, [side]: EXPECT.drop });
  }

  function doubleAnswer() {
    const view = lastView.current;
    if (view?.type !== "duel" || view.phase !== "question" || view.yourAnswer !== null) {
      return setExpect({ ...expect, you: EXPECT.noQuestion });
    }
    for (const option of [0, 1]) phones.you.send({ type: "answer", round: view.round, option });
    setExpect({ ...expect, you: EXPECT.double });
  }

  function column(side: Side, title: string, extra: ReactNode) {
    return (
      <section className="column" aria-label={title}>
        <h2>{title}</h2>
        <PhoneFrame
          side={side}
          title={title}
          duelId={duels[side]}
          load={loads[side]}
          closed={closed[side]}
          cut={cut[side]}
          skew={skew[side]}
          narrow={side === "rival" && narrow}
        />
        <div className="controls">
          <button type="button" aria-pressed={cut[side]} onClick={() => toggleCut(side)}>
            Cut the network
          </button>
          <button type="button" onClick={() => drop(side)} disabled={closed[side]}>
            Drop the connection
          </button>
          <button type="button" aria-pressed={closed[side]} onClick={() => toggleClosed(side)}>
            {closed[side] ? "Open the app" : "Close the app"}
          </button>
          <button type="button" aria-pressed={skew[side] !== 0} onClick={() => toggleClock(side)}>
            Wrong clock
          </button>
          {extra}
        </div>
        <p className="expect" aria-live="polite">
          {expect[side]}
        </p>
      </section>
    );
  }

  return (
    <main className="demo">
      <header className="intro">
        <h1>Quiz Battle</h1>
        <p>
          Two phones and the duel server, all in this tab.{" "}
          {playing === "bot"
            ? `Join ${RIVAL}'s duel on your phone, then break things with the buttons under the phones`
            : "Send the link from your phone to a second tab, then break things with the buttons under your phone"}{" "}
          and read in the server log how the room copes.
        </p>
        <p className="aside">
          The phones run the real client. The room is the real Durable Object code from the
          repository, with sockets, storage and alarms replaced by small in-page ones. Nothing
          leaves this browser. <a href="https://github.com/ka1nyy/quiz-battle">Source on GitHub</a>
        </p>
      </header>

      <div className="stage">
        {column(
          "you",
          "Your phone",
          <>
            <button type="button" onClick={doubleAnswer} disabled={closed.you}>
              Double answer
            </button>
            <a
              className="control"
              href={`${phoneLink(duels.you)}&as=${phones.you.playerId}`}
              target="_blank"
              rel="noreferrer"
              onClick={() => setExpect({ ...expect, you: EXPECT.twice })}
            >
              Open it in a second tab
            </a>
          </>,
        )}
        {playing === "bot" ? (
          column(
            "rival",
            `${RIVAL}'s phone, played by rules`,
            <label className="switch">
              <input type="checkbox" checked={narrow} onChange={() => setNarrow(!narrow)} />
              Narrow screen
            </label>,
          )
        ) : (
          <section className="column friend" aria-label="The second phone">
            <h2>The second phone is another tab</h2>
            <p>
              Open the link from your phone in a new tab of this browser. That tab is the second
              player. Its socket travels to this tab over a BroadcastChannel and the room keeps
              running here, so keep this tab open.
            </p>
            <a className="button" href={phoneLink(duels.you)} target="_blank" rel="noreferrer">
              Open the second phone
            </a>
            <p className="aside">
              Close that tab during a question, and this side sees the countdown to a forfeit.
            </p>
          </section>
        )}

        <section className="log" aria-label="Server log">
          <div className="log-head">
            <h2>Server log</h2>
            <button
              type="button"
              onClick={() => cloud.room(duels.you).evict()}
              title="Throw the room object away. The next event builds a new one from storage."
            >
              Evict the room
            </button>
          </div>
          <Log entries={log} />
          <form
            className="new-duel"
            onSubmit={(event) => {
              event.preventDefault();
              void newDuel();
            }}
          >
            <label>
              Topic
              <select value={topic} onChange={(event) => setTopic(event.target.value)}>
                {TOPICS.map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.title} ({each.questions})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Against
              <select value={mode} onChange={(event) => setMode(event.target.value as Mode)}>
                <option value="bot">{RIVAL}, played by rules</option>
                <option value="friend">a friend in another tab</option>
              </select>
            </label>
            <button type="submit">New duel</button>
          </form>
        </section>
      </div>
    </main>
  );
}

interface PhoneProps {
  side: Side;
  title: string;
  duelId: string;
  load: number;
  closed: boolean;
  cut: boolean;
  skew: number;
  narrow: boolean;
}

function PhoneFrame({ side, title, duelId, load, closed, cut, skew, narrow }: PhoneProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const clock = useClock(skew);

  // The page in the phone keeps its own Date. The client never reads it, which is the point.
  const setClock = useCallback(() => {
    const page = frame.current?.contentWindow as (Window & typeof globalThis) | null | undefined;
    if (page) page.Date.now = () => Date.now() + skew;
  }, [skew]);
  useEffect(setClock, [setClock]);

  return (
    <div className={`phone ${narrow ? "narrow" : ""}`}>
      <div className="status" aria-hidden="true">
        <span>{clock}</span>
        <span>{cut ? "no signal" : "4G"}</span>
      </div>
      {closed || !duelId ? (
        <div className="screen off">{closed ? "The app is closed." : "Starting…"}</div>
      ) : (
        <iframe
          key={`${duelId}-${load}`}
          ref={frame}
          className="screen"
          name={side}
          title={title}
          src={`phone.html?duel=${duelId}`}
          onLoad={setClock}
        />
      )}
    </div>
  );
}

function useClock(skew: number): string {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return new Date(now + skew).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

function Log({ entries }: { entries: LogEntry[] }) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const element = list.current;
    if (element && entries.length > 0) element.scrollTop = element.scrollHeight;
  }, [entries]);
  return (
    <ol ref={list} className="entries">
      {entries.map((entry) => (
        <li key={entry.seq}>
          <time>{stamp(entry.at)}</time> <b>{entry.event}</b>
          {entry.changes.map((change) => (
            <span key={change}>{change}</span>
          ))}
        </li>
      ))}
    </ol>
  );
}

const stamp = (at: number) =>
  `${new Date(at).toLocaleTimeString("en-GB", { hour12: false })}.${String(at % 1000).padStart(3, "0")}`;

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
