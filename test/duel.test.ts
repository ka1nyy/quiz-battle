import { describe, expect, test } from "vitest";
import { QUESTION_TIME } from "../src/protocol";
import * as rules from "../src/worker/duel";

const { COUNTDOWN, GRACE, REVEAL_TIME } = rules;
const T0 = 1_000_000;
const RIGHT = 2;
const WRONG = 0;

const present = (duel: rules.Duel, now: number, ...ids: string[]) =>
  rules.markPresence(duel, new Set(ids), now);

/** Alice hosts, Bob has joined, and the first question opens at T0. */
function openedDuel(): rules.Duel {
  const questions = Array.from({ length: rules.ROUNDS }, (_, index) => ({
    text: `Question ${index}`,
    options: ["a", "b", "c", "d"],
    correct: RIGHT,
    note: "because",
    source: null,
  }));
  const duel = rules.createDuel(
    { id: "t", title: "Topic" },
    questions,
    { id: "alice", name: "Alice" },
    T0 - COUNTDOWN,
  );
  present(duel, T0 - COUNTDOWN, "alice");
  rules.join(duel, "bob", "Bob");
  rules.start(duel, "alice", T0 - COUNTDOWN);
  rules.advance(duel, T0);
  return duel;
}

/** Plays rounds until the duel is over. Each list says who answers right. */
function playOut(duel: rules.Duel, right: string[][]) {
  let now = T0;
  for (const winners of right) {
    for (const id of ["alice", "bob"]) {
      rules.answer(duel, id, duel.round, winners.includes(id) ? RIGHT : WRONG, now);
    }
    now += REVEAL_TIME;
    rules.advance(duel, now);
  }
}

describe("before the start", () => {
  const waiting = () => {
    const duel = rules.createDuel({ id: "t", title: "T" }, [], { id: "alice", name: "A" }, T0);
    present(duel, T0, "alice");
    return duel;
  };

  test("only the host starts, and only when the guest is there", () => {
    const duel = waiting();
    rules.start(duel, "alice", T0);
    expect(duel.phase).toBe("waiting");

    rules.join(duel, "bob", "Bob");
    rules.start(duel, "bob", T0);
    expect(duel.phase).toBe("waiting");

    present(duel, T0, "alice");
    rules.start(duel, "alice", T0);
    expect(duel.phase).toBe("waiting");

    present(duel, T0, "alice", "bob");
    rules.start(duel, "alice", T0);
    expect(duel.phase).toBe("countdown");
  });

  test("the second seat is taken by one guest, and is free again when they leave", () => {
    const duel = waiting();
    rules.join(duel, "bob", "Bob");
    rules.join(duel, "carol", "Carol");
    expect(duel.players[1]?.id).toBe("bob");

    present(duel, T0, "alice");
    rules.join(duel, "carol", "Carol");
    expect(duel.players.map(({ id }) => id)).toEqual(["alice", "carol"]);

    rules.leave(duel, "carol", T0);
    expect(rules.hasFreeSeat(duel)).toBe(true);
  });
});

describe("answers", () => {
  test.each([
    [0, 150],
    [1, 149],
    [8_400, 129],
    [QUESTION_TIME / 2, 125],
    [QUESTION_TIME - 1, 100],
  ])("a right answer after %i ms is worth %i points", (elapsed, points) => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, RIGHT, T0 + elapsed);
    expect(duel.players[0]?.answers[0]).toEqual({ option: RIGHT, points });
  });

  test("a wrong answer is worth nothing, however fast", () => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, WRONG, T0);
    expect(duel.players[0]?.answers[0]).toEqual({ option: WRONG, points: 0 });
  });

  test("the deadline itself is too late", () => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, RIGHT, T0 + QUESTION_TIME);
    expect(duel.players[0]?.answers[0]).toBeUndefined();
  });

  test("the first answer stays", () => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, WRONG, T0);
    rules.answer(duel, "alice", 0, RIGHT, T0);
    expect(duel.players[0]?.answers[0]?.option).toBe(WRONG);
  });

  test.each([
    ["another round", "alice", 1, RIGHT],
    ["an option that does not exist", "alice", 0, 4],
    ["a negative option", "alice", 0, -1],
    ["a stranger", "carol", 0, RIGHT],
  ])("an answer from or to %s changes nothing", (_, id, round, option) => {
    const duel = openedDuel();
    const before = structuredClone(duel);
    rules.answer(duel, id, round, option, T0);
    expect(duel).toEqual(before);
  });

  test("an answer during the reveal changes nothing", () => {
    const duel = openedDuel();
    rules.advance(duel, T0 + QUESTION_TIME);
    rules.answer(duel, "alice", 0, RIGHT, T0 + QUESTION_TIME + 1);
    expect(duel.players[0]?.answers[0]).toBeUndefined();
  });
});

describe("the clock", () => {
  test("a round closes at the deadline, and at once when both have answered", () => {
    const slow = openedDuel();
    rules.answer(slow, "alice", 0, RIGHT, T0);
    rules.advance(slow, T0 + QUESTION_TIME - 1);
    expect(slow.phase).toBe("question");
    rules.advance(slow, T0 + QUESTION_TIME);
    expect(slow.phase).toBe("reveal");

    const fast = openedDuel();
    rules.answer(fast, "alice", 0, RIGHT, T0 + 10);
    rules.answer(fast, "bob", 0, WRONG, T0 + 20);
    expect(fast).toMatchObject({ phase: "reveal", deadline: T0 + 20 + REVEAL_TIME });
  });

  test("a late alarm gives the next question its full time", () => {
    const duel = openedDuel();
    rules.advance(duel, T0 + QUESTION_TIME);
    const late = T0 + QUESTION_TIME + REVEAL_TIME + 90_000;
    rules.advance(duel, late);
    expect(duel).toMatchObject({ phase: "question", round: 1, deadline: late + QUESTION_TIME });
  });

  test("the last round ends the duel without a reveal", () => {
    const duel = openedDuel();
    playOut(duel, [["alice"], ["bob"], [], ["alice", "bob"], ["alice"]]);
    expect(duel).toMatchObject({
      phase: "finished",
      result: { winner: "alice", reason: "score" },
    });
    expect(duel.players.map((player) => rules.score(duel, player))).toEqual([450, 300]);
  });

  test("equal points make a draw", () => {
    const duel = openedDuel();
    playOut(duel, [["alice"], ["bob"], [], [], []]);
    expect(duel.result).toEqual({ winner: null, reason: "score" });
    expect(rules.viewFor(duel, "bob", T0).result?.outcome).toBe("draw");
  });
});

describe("leaving", () => {
  test("giving up hands the duel to the opponent, whatever the score", () => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, RIGHT, T0);
    rules.leave(duel, "alice", T0 + 1);
    expect(duel.result).toEqual({ winner: "bob", reason: "left" });
  });

  test("a decided duel cannot be given up", () => {
    const duel = openedDuel();
    playOut(duel, [["alice"], [], [], [], []]);
    rules.leave(duel, "alice", T0);
    expect(duel.result).toEqual({ winner: "alice", reason: "score" });
  });

  test("an absent player loses when the grace period ends, and not earlier", () => {
    const duel = openedDuel();
    present(duel, T0 + 5_000, "alice");
    present(duel, T0 + 9_000, "alice");
    rules.advance(duel, T0 + 5_000 + GRACE - 1);
    expect(duel.phase).not.toBe("finished");
    rules.advance(duel, T0 + 5_000 + GRACE);
    expect(duel.result).toEqual({ winner: "alice", reason: "disconnected" });
  });

  test("coming back in time cancels the forfeit", () => {
    const duel = openedDuel();
    present(duel, T0, "alice");
    present(duel, T0 + GRACE - 1, "alice", "bob");
    rules.advance(duel, T0 + GRACE);
    expect(duel.phase).toBe("reveal");
  });

  test("with both gone, the one who comes back wins", () => {
    const duel = openedDuel();
    present(duel, T0, "alice");
    present(duel, T0 + 15_000);
    rules.advance(duel, T0 + GRACE);
    expect(duel.phase).not.toBe("finished");
    present(duel, T0 + GRACE + 1_000, "alice");
    rules.advance(duel, T0 + GRACE + 1_000);
    expect(duel.result).toEqual({ winner: "alice", reason: "disconnected" });
  });

  test("with both gone for good, nobody wins", () => {
    const duel = openedDuel();
    present(duel, T0, "alice");
    present(duel, T0 + 15_000);
    rules.advance(duel, T0 + 15_000 + GRACE);
    expect(duel.result).toEqual({ winner: null, reason: "abandoned" });
    expect(rules.viewFor(duel, "alice", T0).result?.outcome).toBe("abandoned");
  });

  test("a last round that ended before the grace period decides the duel", () => {
    const duel = openedDuel();
    playOut(duel, [["bob"], [], [], []]);
    const opened = duel.deadline - QUESTION_TIME;
    present(duel, opened + 1, "alice");
    rules.advance(duel, opened + 60_000);
    expect(duel.result).toEqual({ winner: "bob", reason: "score" });
  });
});

describe("what a player sees", () => {
  test("an open question carries neither the answer nor a hint in the score", () => {
    const duel = openedDuel();
    rules.answer(duel, "bob", 0, RIGHT, T0);
    const view = rules.viewFor(duel, "alice", T0);
    expect(view.question).toEqual({ text: "Question 0", options: ["a", "b", "c", "d"] });
    expect(view.closed).toEqual([]);
    expect(view.opponent).toEqual({ name: "Bob", score: 0, answered: true, forfeitsIn: null });
    expect(JSON.stringify(view)).not.toMatch(/correct|because|bob/);
  });

  test("a closed round shows both answers from the side of the player", () => {
    const duel = openedDuel();
    rules.answer(duel, "alice", 0, RIGHT, T0);
    rules.answer(duel, "bob", 0, WRONG, T0);
    const view = rules.viewFor(duel, "bob", T0 + 1_000);
    expect(view).toMatchObject({ phase: "reveal", question: null, timeLeft: REVEAL_TIME - 1_000 });
    expect(view.closed).toMatchObject([
      { correct: RIGHT, you: { option: WRONG }, opponent: { option: RIGHT, points: 150 } },
    ]);
  });
});
