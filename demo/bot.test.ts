import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type DuelView, PING_EVERY, QUESTION_TIME, type ServerMessage } from "../src/protocol";
import { ACCURACY, Bot, planAnswer } from "./bot";
import { Cloud } from "./runtime/cloud";
import { Phone } from "./runtime/phone";

const question = { text: "Which planet has the shortest day?", options: ["A", "B", "C", "D"] };

/** The same numbers on every run. */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("the bot is right about as often as it should be, and never too fast or too late", () => {
  const random = seeded(7);
  const plans = Array.from({ length: 2_000 }, () => planAnswer(question, 2, random));
  const right = plans.filter(({ option }) => option === 2).length / plans.length;
  expect(right).toBeCloseTo(ACCURACY, 1);
  for (const { delay, option } of plans) {
    expect(delay).toBeGreaterThan(2_000);
    expect(delay).toBeLessThanOrEqual(QUESTION_TIME - 1_500);
    expect(option).toBeGreaterThanOrEqual(0);
    expect(option).toBeLessThan(4);
  }
});

test("a longer question takes longer to read", () => {
  const long = { ...question, text: question.text.repeat(4) };
  expect(planAnswer(long, 0, () => 0).delay).toBeGreaterThan(
    planAnswer(question, 0, () => 0).delay,
  );
});

test("the bot hosts, starts when the guest is there, and plays every round", async () => {
  const cloud = new Cloud();
  const rival = new Phone("rival", "Aigerim", cloud);
  const you = new Phone("you", "Max", cloud);
  const id = await cloud.createDuel("space", { id: "rival", name: "Aigerim" });
  const goneTo: string[] = [];
  new Bot(
    rival,
    "Aigerim",
    cloud,
    () => id,
    (next) => goneTo.push(next),
    seeded(1),
  );

  // Both pages are plain sockets here; on the demo page they are the real client.
  const rivalPage = new (rival.socketClass())(`/api/duels/${id}/socket`);
  const page = new (you.socketClass())(`/api/duels/${id}/socket`);
  const heard: ServerMessage[] = [];
  page.onmessage = ({ data }) => {
    if (data !== "pong") heard.push(JSON.parse(data));
  };
  setInterval(() => {
    page.send("ping");
    rivalPage.send("ping");
  }, PING_EVERY);
  await vi.advanceTimersByTimeAsync(200);
  page.send(JSON.stringify({ type: "join", name: "Max" }));

  await vi.advanceTimersByTimeAsync(5 * 26_000 + 5_000);
  const last = heard.at(-1) as DuelView;
  expect(last.phase).toBe("finished");
  expect(last.result?.reason).toBe("score");
  expect(last.closed.every((round) => round.opponent !== null)).toBe(true);

  // Nobody asked for a rematch, so the bot does, and goes to the new room.
  await vi.advanceTimersByTimeAsync(9_000);
  const offer = (heard.at(-1) as DuelView).rematch;
  expect(offer?.byYou).toBe(false);
  expect(goneTo).toEqual([offer?.id]);
});
