/**
 * The rules of a duel: plain functions over plain data. No sockets, no storage and no clock,
 * so every rule can be tested at an exact millisecond.
 */
import {
  type ClosedRound,
  type DuelView,
  type EndReason,
  type Phase,
  type PlayerView,
  QUESTION_TIME,
} from "../protocol";

export const ROUNDS = 5;
export const COUNTDOWN = 3_000;
export const REVEAL_TIME = 6_000;
export const GRACE = 20_000;
const CORRECT_POINTS = 100;
const SPEED_BONUS = 50;
const WAITING_ROOM_LIFE = 30 * 60_000;
const RESULT_LIFE = 60 * 60_000;

export interface Question {
  text: string;
  options: string[];
  correct: number;
  note: string;
  source: string | null;
}

interface Answer {
  option: number;
  points: number;
}

export interface Player {
  id: string;
  name: string;
  /** By round. A hole is a question the player did not answer. */
  answers: (Answer | undefined)[];
  absentSince: number | null;
}

export interface Duel {
  topicId: string;
  topic: string;
  questions: Question[];
  /** The host is first. */
  players: Player[];
  phase: Phase;
  round: number;
  /** When the phase ends. In "waiting" and "finished" that is when the room is deleted. */
  deadline: number;
  result: { winner: string | null; reason: EndReason } | null;
  saved: boolean;
  rematch: { id: string; host: string } | null;
}

export function createDuel(
  topic: { id: string; title: string },
  questions: Question[],
  host: { id: string; name: string },
  now: number,
): Duel {
  return {
    topicId: topic.id,
    topic: topic.title,
    questions,
    players: [{ ...host, answers: [], absentSince: now }],
    phase: "waiting",
    round: -1,
    deadline: now + WAITING_ROOM_LIFE,
    result: null,
    saved: false,
    rematch: null,
  };
}

const playerOf = (duel: Duel, id: string) => duel.players.find((player) => player.id === id);
const opponentOf = (duel: Duel, id: string) => duel.players.find((player) => player.id !== id);

export const isPlayer = (duel: Duel, id: string) => playerOf(duel, id) !== undefined;

export const inPlay = (duel: Duel) => duel.phase !== "waiting" && duel.phase !== "finished";

/** A guest who left before the start does not block the seat. */
export function hasFreeSeat(duel: Duel): boolean {
  const guest = duel.players[1];
  return duel.phase === "waiting" && (guest === undefined || guest.absentSince !== null);
}

export function join(duel: Duel, id: string, name: string): void {
  if (isPlayer(duel, id) || !hasFreeSeat(duel)) return;
  duel.players[1] = { id, name, answers: [], absentSince: null };
}

export function start(duel: Duel, id: string, now: number): void {
  const [host, guest] = duel.players;
  if (duel.phase !== "waiting" || host?.id !== id || guest?.absentSince !== null) return;
  enter(duel, "countdown", now + COUNTDOWN);
}

export function answer(duel: Duel, id: string, round: number, option: number, now: number): void {
  const player = playerOf(duel, id);
  const question = duel.questions[duel.round];
  if (duel.phase !== "question" || round !== duel.round || now >= duel.deadline) return;
  if (!player || player.answers[round] || !question || !(option in question.options)) return;

  // Multiplied first: 50 * 0.58 is 28.999… in floating point, and the player would lose a point.
  const bonus = Math.floor((SPEED_BONUS * (duel.deadline - now)) / QUESTION_TIME);
  const points = option === question.correct ? CORRECT_POINTS + bonus : 0;
  player.answers[round] = { option, points };
  if (duel.players.every((each) => each.answers[round])) closeRound(duel, now);
}

export function leave(duel: Duel, id: string, now: number): void {
  if (inPlay(duel)) finish(duel, opponentOf(duel, id)?.id ?? null, "left", now);
  else if (duel.phase === "waiting" && duel.players[1]?.id === id) duel.players.pop();
}

export function markPresence(duel: Duel, present: Set<string>, now: number): void {
  for (const player of duel.players) {
    player.absentSince = present.has(player.id) ? null : (player.absentSince ?? now);
  }
}

/** Applies everything that is due by `now`, in the order in which it was due. */
export function advance(duel: Duel, now: number): void {
  while (inPlay(duel)) {
    const forfeit = forfeitAt(duel);
    if (forfeit <= now && forfeit < duel.deadline) {
      const winner = duel.players.find((player) => player.absentSince === null);
      finish(duel, winner?.id ?? null, winner ? "disconnected" : "abandoned", now);
    } else if (duel.deadline <= now) {
      if (duel.phase === "question") closeRound(duel, now);
      else openRound(duel, now);
    } else {
      return;
    }
  }
}

/** The next moment at which `advance` has something to do, or the room is due for deletion. */
export const nextEventAt = (duel: Duel) =>
  inPlay(duel) ? Math.min(duel.deadline, forfeitAt(duel)) : duel.deadline;

export const isExpired = (duel: Duel, now: number) => !inPlay(duel) && duel.deadline <= now;

/** With both players gone, the later one decides: they may still come back and win. */
function forfeitAt(duel: Duel): number {
  const deadlines = duel.players.map((player) =>
    player.absentSince === null ? Number.POSITIVE_INFINITY : player.absentSince + GRACE,
  );
  return deadlines.includes(Number.POSITIVE_INFINITY)
    ? Math.min(...deadlines)
    : Math.max(...deadlines);
}

function enter(duel: Duel, phase: Phase, deadline: number): void {
  duel.phase = phase;
  duel.deadline = deadline;
}

/** Counted from `now`, not from the previous deadline: a late alarm must not shorten a question. */
function openRound(duel: Duel, now: number): void {
  duel.round += 1;
  enter(duel, "question", now + QUESTION_TIME);
}

function closeRound(duel: Duel, now: number): void {
  if (duel.round < duel.questions.length - 1) {
    enter(duel, "reveal", now + REVEAL_TIME);
    return;
  }
  // No reveal after the last round: leaving during it would turn a decided duel into a forfeit.
  const [host, guest] = duel.players.map(({ id, answers }) => ({ id, points: sum(answers) }));
  if (!host || !guest) return;
  const winner = host.points === guest.points ? null : host.points > guest.points ? host : guest;
  finish(duel, winner?.id ?? null, "score", now);
}

function finish(duel: Duel, winner: string | null, reason: EndReason, now: number): void {
  duel.result = { winner, reason };
  enter(duel, "finished", now + RESULT_LIFE);
}

/** The open question is left out: a score that moved would tell whether the answer was right. */
const closedRounds = (duel: Duel) => (duel.phase === "question" ? duel.round : duel.round + 1);

export const score = (duel: Duel, { answers }: Player) => sum(answers.slice(0, closedRounds(duel)));

const sum = (answers: Player["answers"]) =>
  answers.reduce((total, given) => total + (given?.points ?? 0), 0);

export function viewFor(duel: Duel, id: string, now: number): DuelView {
  const you = playerOf(duel, id);
  if (!you) throw new Error("only a player can see the duel");
  const opponent = opponentOf(duel, id);
  const question = duel.phase === "question" ? duel.questions[duel.round] : undefined;

  const playerView = (player: Player): PlayerView => ({
    name: player.name,
    score: score(duel, player),
    answered: player.answers[duel.round] !== undefined,
    forfeitsIn: player.absentSince === null ? null : Math.max(0, player.absentSince + GRACE - now),
  });

  return {
    type: "duel",
    phase: duel.phase,
    topic: duel.topic,
    round: duel.round,
    rounds: duel.questions.length,
    timeLeft: Math.max(0, duel.deadline - now),
    you: playerView(you),
    opponent: opponent ? playerView(opponent) : null,
    isHost: duel.players[0] === you,
    question: question ? { text: question.text, options: question.options } : null,
    yourAnswer: you.answers[duel.round]?.option ?? null,
    closed: duel.questions.slice(0, closedRounds(duel)).map(
      (each, round): ClosedRound => ({
        ...each,
        you: you.answers[round] ?? null,
        opponent: opponent?.answers[round] ?? null,
      }),
    ),
    result: duel.result && {
      outcome: outcomeFor(duel.result, id),
      reason: duel.result.reason,
    },
    rematch: duel.rematch && { id: duel.rematch.id, byYou: duel.rematch.host === id },
  };
}

export function outcomeFor(result: NonNullable<Duel["result"]>, id: string) {
  if (result.reason === "abandoned") return "abandoned";
  if (result.winner === null) return "draw";
  return result.winner === id ? "won" : "lost";
}
