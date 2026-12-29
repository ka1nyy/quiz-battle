/** What travels over the duel socket. The client also sends "ping" and gets "pong" back. */

export type Command =
  | { type: "join"; name: string }
  | { type: "start" }
  | { type: "answer"; round: number; option: number }
  | { type: "leave" }
  | { type: "rematch" };

export type ServerMessage = Invitation | DuelView;

/** Sent to someone who opened the link while the second seat is free. */
export interface Invitation {
  type: "invitation";
  host: string;
  topic: string;
}

/** The whole duel as one player may see it. Sent after every change, so there are no deltas to lose. */
export interface DuelView {
  type: "duel";
  phase: Phase;
  topic: string;
  /** Starts from 0, and is -1 until the first question. */
  round: number;
  rounds: number;
  /** Milliseconds until the phase ends. A duration, so the clock of the device does not matter. */
  timeLeft: number;
  you: PlayerView;
  opponent: PlayerView | null;
  isHost: boolean;
  question: { text: string; options: string[] } | null;
  yourAnswer: number | null;
  /** Closed rounds only: the open one never carries its answer. */
  closed: ClosedRound[];
  result: DuelResult | null;
  rematch: { id: string; byYou: boolean } | null;
}

export type Phase = "waiting" | "countdown" | "question" | "reveal" | "finished";

export interface PlayerView {
  name: string;
  score: number;
  answered: boolean;
  /** Milliseconds until an absent player loses, or null while connected. */
  forfeitsIn: number | null;
}

export interface ClosedRound {
  text: string;
  options: string[];
  correct: number;
  note: string;
  source: string | null;
  you: Pick | null;
  opponent: Pick | null;
}

export interface Pick {
  option: number;
  points: number;
}

export interface DuelResult {
  outcome: "won" | "lost" | "draw" | "abandoned";
  reason: EndReason;
}

export type EndReason = "score" | "left" | "disconnected" | "abandoned";

export interface HomeData {
  topics: { id: string; title: string; description: string; questions: number }[];
  leaders: { name: string; wins: number; duels: number; points: number }[];
}

export const CLOSE = {
  replaced: 4000,
  full: 4001,
  gone: 4002,
} as const;

export const QUESTION_TIME = 20_000;

/** How often the client pings, and how long a silent connection counts as alive. */
export const PING_EVERY = 4_000;
export const SILENCE_LIMIT = 10_000;

export const NAME_LIMIT = 20;

export function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // \p{C} covers control characters and the invisible ones that flip or fake text.
  const name = value.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim();
  return name.length > 0 && [...name].length <= NAME_LIMIT ? name : null;
}

export function parseCommand(raw: string | ArrayBuffer): Command | null {
  if (typeof raw !== "string" || raw.length > 500) return null;
  let message: Record<string, unknown> | null;
  try {
    message = JSON.parse(raw);
  } catch {
    return null;
  }
  switch (message?.type) {
    case "start":
    case "leave":
    case "rematch":
      return { type: message.type };
    case "join": {
      const name = cleanName(message.name);
      return name === null ? null : { type: "join", name };
    }
    case "answer": {
      const { round, option } = message;
      return Number.isInteger(round) && Number.isInteger(option)
        ? { type: "answer", round: round as number, option: option as number }
        : null;
    }
    default:
      return null;
  }
}
