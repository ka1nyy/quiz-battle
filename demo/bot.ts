/**
 * The opponent on the demo page. It plays by rules, through its own phone and its own socket, so
 * it is slowed down by the same network and lost with the same cut line as a person would be.
 */
import { type DuelView, QUESTION_TIME, type ServerMessage } from "../src/protocol";
import type { Cloud } from "./runtime/cloud";
import type { Phone } from "./runtime/phone";

/** How often the opponent picks the right option. */
export const ACCURACY = 0.7;
const READING_SPEED = 22; // characters a second
const LATEST = QUESTION_TIME - 1_500;

export interface Plan {
  delay: number;
  option: number;
}

/** Reads the question and the options, thinks a little, and is sometimes wrong. */
export function planAnswer(
  question: { text: string; options: string[] },
  correct: number,
  random: () => number = Math.random,
): Plan {
  const characters = question.text.length + question.options.join("").length;
  const reading = 800 + (1000 * characters) / READING_SPEED;
  // An exponential tail: most answers come soon after reading, a few take much longer.
  const thinking = -1800 * Math.log(1 - random());
  const delay = Math.round(Math.min(LATEST, reading + thinking));
  if (random() < ACCURACY) return { delay, option: correct };
  const wrong = question.options.map((_, index) => index).filter((index) => index !== correct);
  return { delay, option: wrong[Math.floor(random() * wrong.length)] ?? 0 };
}

export class Bot {
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** What the pending timer is for, so a repeated view does not start it again. */
  private intent = "";

  constructor(
    private readonly phone: Phone,
    private readonly name: string,
    private readonly cloud: Cloud,
    private readonly duelId: () => string,
    private readonly goTo: (duelId: string) => void,
    private readonly random: () => number = Math.random,
  ) {
    phone.onMessage = (data) => {
      if (data !== "pong") this.see(JSON.parse(data) as ServerMessage);
    };
  }

  stop(): void {
    clearTimeout(this.timer);
    this.intent = "";
  }

  private see(message: ServerMessage): void {
    if (message.type === "invitation") {
      this.after("join", 1_500, () => this.phone.send({ type: "join", name: this.name }));
    } else {
      this.act(message);
    }
  }

  private act(view: DuelView): void {
    if (view.phase !== "question" && this.intent.startsWith("answer")) this.stop();
    const opponentHere = view.opponent !== null && view.opponent.forfeitsIn === null;
    if (view.phase === "waiting" && view.isHost && opponentHere) {
      this.after("start", 1_200, () => this.phone.send({ type: "start" }));
    } else if (view.phase === "question" && view.yourAnswer === null) {
      this.answer(view);
    } else if (view.phase === "finished" && !view.rematch) {
      this.after("offer a rematch", 8_000, () => this.phone.send({ type: "rematch" }));
    } else if (view.phase === "finished" && view.rematch) {
      const { id, byYou } = view.rematch;
      // The one who asked goes first and waits there, as a person who asked would.
      this.after(`go to ${id}`, byYou ? 0 : 2_500, () => this.goTo(id));
    }
  }

  private answer(view: DuelView): void {
    const question = this.cloud.peek(this.duelId())?.questions[view.round];
    const intent = `answer ${view.round}`;
    if (!question || !view.question || this.intent === intent) return;
    const plan = planAnswer(view.question, question.correct, this.random);
    this.after(intent, Math.min(plan.delay, view.timeLeft - 200), () => {
      this.phone.send({ type: "answer", round: view.round, option: plan.option });
    });
  }

  private after(intent: string, delay: number, act: () => void): void {
    if (this.intent === intent) return;
    clearTimeout(this.timer);
    this.intent = intent;
    this.timer = setTimeout(() => {
      // A send can fail on a cut line. The next view from the server brings the bot back here.
      this.intent = "";
      act();
    }, delay);
  }
}
