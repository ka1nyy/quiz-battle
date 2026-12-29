import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  CLOSE,
  type DuelView,
  PING_EVERY,
  QUESTION_TIME,
  type ServerMessage,
} from "../../src/protocol";
import { COUNTDOWN, GRACE } from "../../src/worker/duel";
import { Cloud, UNCHANGED } from "./cloud";
import { ABNORMAL, HANDSHAKE_TIMEOUT } from "./network";
import { Phone } from "./phone";

/** A page in a phone, reduced to a socket that pings like useDuel.ts and keeps what it hears. */
function openPage(phone: Phone, duelId: string) {
  const Socket = phone.socketClass();
  const socket = new Socket(`/api/duels/${duelId}/socket`);
  const messages: ServerMessage[] = [];
  const pings = setInterval(() => socket.send("ping"), PING_EVERY);
  const page = {
    closedWith: null as number | null,
    view: () => messages.at(-1) as DuelView,
    send: (command: object) => socket.send(JSON.stringify(command)),
    stop: () => clearInterval(pings),
  };
  socket.onmessage = ({ data }) => {
    if (data !== "pong") messages.push(JSON.parse(data));
  };
  socket.onclose = ({ code }) => {
    page.closedWith = code;
  };
  return page;
}

let cloud: Cloud;
let alice: Phone;
let bob: Phone;
let log: string[];

beforeEach(() => {
  vi.useFakeTimers();
  cloud = new Cloud();
  log = [];
  cloud.onLog = (entry) => log.push(entry.event, ...entry.changes);
  alice = new Phone("alice", "Alice's phone", cloud);
  bob = new Phone("bob", "Bob's phone", cloud);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Alice hosts, Bob joins, and the first question is open. */
async function startedDuel() {
  const id = await cloud.createDuel("space", { id: "alice", name: "Alice" });
  const host = openPage(alice, id);
  const guest = openPage(bob, id);
  await vi.advanceTimersByTimeAsync(200);
  guest.send({ type: "join", name: "Bob" });
  await vi.advanceTimersByTimeAsync(200);
  host.send({ type: "start" });
  await vi.advanceTimersByTimeAsync(COUNTDOWN + 200);
  return { id, host, guest };
}

describe("the real room in the tab", () => {
  test("plays a duel to the end and saves the result once", async () => {
    const { id, host, guest } = await startedDuel();
    for (let round = 0; round < 5; round += 1) {
      expect(host.view()).toMatchObject({ phase: "question", round });
      const correct = cloud.peek(id)?.questions[round]?.correct ?? -1;
      host.send({ type: "answer", round, option: correct });
      guest.send({ type: "answer", round, option: (correct + 1) % 4 });
      await vi.advanceTimersByTimeAsync(7_000);
    }
    expect(host.view().result).toEqual({ outcome: "won", reason: "score" });
    expect(guest.view().result).toEqual({ outcome: "lost", reason: "score" });
    expect(cloud.results).toHaveLength(2);
    expect(log).toContain("result copied to the database");

    guest.send({ type: "rematch" });
    await vi.advanceTimersByTimeAsync(200);
    const rematch = host.view().rematch;
    expect(rematch?.byYou).toBe(false);
    expect(cloud.peek(rematch?.id ?? "")?.players[0]?.name).toBe("Bob");
  });

  test("a guest on a cut line is noticed by the silence and loses after the grace", async () => {
    const { host, guest } = await startedDuel();
    bob.line.cut = true;
    guest.stop();
    // Silence for 10 s, a presence check up to 5 s later, then the grace.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(host.view().opponent?.forfeitsIn).toBeGreaterThanOrEqual(GRACE - 5_000);
    expect(log).toContain("Bob is away and loses in 20 s unless back");
    await vi.advanceTimersByTimeAsync(GRACE);
    expect(host.view().result).toEqual({ outcome: "won", reason: "disconnected" });
  });

  test("a phone that comes back in time continues the same round", async () => {
    const { id, host, guest } = await startedDuel();
    bob.line.cut = true;
    guest.stop();
    await vi.advanceTimersByTimeAsync(15_000);
    bob.line.cut = false;
    const again = openPage(bob, id);
    await vi.advanceTimersByTimeAsync(200);
    expect(again.view()).toMatchObject({ phase: "question", round: 0 });
    expect(again.view().timeLeft).toBeLessThan(QUESTION_TIME - 15_000);
    expect(host.view().opponent?.forfeitsIn).toBeNull();
  });

  test("of two answers sent in the same millisecond, the first counts", async () => {
    const { id, guest } = await startedDuel();
    const correct = cloud.peek(id)?.questions[0]?.correct ?? -1;
    const wrong = (correct + 1) % 4;
    const seen = log.length;
    guest.send({ type: "answer", round: 0, option: correct });
    guest.send({ type: "answer", round: 0, option: wrong });
    await vi.advanceTimersByTimeAsync(200);
    expect(log.slice(seen)).toEqual([
      "Bob's phone sent answer",
      "Bob answered",
      "Bob's phone sent answer",
      UNCHANGED,
    ]);
    expect(cloud.peek(id)?.players[1]?.answers[0]?.option).toBe(correct);
    expect(guest.view().yourAnswer).toBe(correct);
  });

  test("an evicted room goes on from storage", async () => {
    const { id, host, guest } = await startedDuel();
    cloud.room(id).evict();
    host.send({ type: "answer", round: 0, option: 0 });
    guest.send({ type: "answer", round: 0, option: 1 });
    await vi.advanceTimersByTimeAsync(200);
    expect(host.view()).toMatchObject({ phase: "reveal", round: 0 });
  });

  test("a dropped connection reaches the room as close 1006", async () => {
    const { host } = await startedDuel();
    bob.drop();
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toContain(`socket of Bob's phone closed, code ${ABNORMAL}`);
    expect(log).toContain("Bob is away and loses in 20 s unless back");
    expect(host.view().opponent?.forfeitsIn).toBeGreaterThan(GRACE - 1_000);
  });

  test("a closed app says goodbye, unless the line is cut", async () => {
    const { host } = await startedDuel();
    alice.line.cut = true;
    alice.shutDown();
    bob.shutDown();
    await vi.advanceTimersByTimeAsync(200);
    expect(log).toContain("socket of Bob's phone closed, code 1001");
    expect(log).not.toContain("socket of Alice's phone closed, code 1001");
    expect(host.closedWith).toBeNull();
  });

  test("a socket to a duel that does not exist is closed as gone", async () => {
    const page = openPage(alice, "0".repeat(64));
    await vi.advanceTimersByTimeAsync(200);
    expect(page.closedWith).toBe(CLOSE.gone);
  });

  test("a handshake lost on a cut line fails, and the room never hears of it", async () => {
    const id = await cloud.createDuel("space", { id: "alice", name: "Alice" });
    alice.line.cut = true;
    const page = openPage(alice, id);
    await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT - 500);
    // Back before the browser gives up: its open was lost, so the room must hear nothing at all.
    alice.line.cut = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(page.closedWith).toBe(ABNORMAL);
    await vi.advanceTimersByTimeAsync(200);
    expect(log.filter((line) => line.startsWith("socket of Alice's phone"))).toEqual([]);
  });
});
