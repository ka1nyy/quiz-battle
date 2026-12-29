import { expect, test } from "vitest";
import * as rules from "../../src/worker/duel";
import { createDuel, type Duel } from "../../src/worker/duel";
import { describeChange } from "./changes";

const T0 = 1_000_000;

function openQuestion(): Duel {
  const questions = Array.from({ length: rules.ROUNDS }, (_, index) => ({
    text: `Q${index}`,
    options: ["a", "b", "c", "d"],
    correct: 2,
    note: "",
    source: null,
  }));
  const duel = createDuel({ id: "t", title: "T" }, questions, { id: "a", name: "Alice" }, T0);
  rules.markPresence(duel, new Set(["a"]), T0);
  rules.join(duel, "b", "Bob");
  rules.start(duel, "a", T0);
  rules.advance(duel, T0 + rules.COUNTDOWN);
  return duel;
}

test("an answer in an open round is logged without the option or the points", () => {
  const before = openQuestion();
  const after = structuredClone(before);
  rules.answer(after, "a", 0, 2, T0 + rules.COUNTDOWN + 1_000);
  expect(describeChange(before, after)).toEqual(["Alice answered"]);
});

test("the closed round shows both picks", () => {
  const before = openQuestion();
  rules.answer(before, "a", 0, 2, T0 + rules.COUNTDOWN);
  const after = structuredClone(before);
  rules.answer(after, "b", 0, 0, T0 + rules.COUNTDOWN);
  expect(describeChange(before, after)).toEqual([
    "Bob answered",
    "round 1 closed: Alice C right, +150; Bob A wrong",
  ]);
});

test("a command that changes nothing gives no lines", () => {
  const duel = openQuestion();
  expect(describeChange(duel, structuredClone(duel))).toEqual([]);
});
