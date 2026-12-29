import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { describe, expect, test, vi } from "vitest";
import { CLOSE, QUESTION_TIME, SILENCE_LIMIT } from "../src/protocol";
import { GRACE, REVEAL_TIME, ROUNDS } from "../src/worker/duel";
import {
  age,
  api,
  correctOption,
  pass,
  savedResults,
  startedDuel,
  storedDuel,
  TestPlayer,
  wakeUp,
} from "./table";

const roomOf = (id: string) => env.DUELS.get(env.DUELS.idFromString(id));

test("a whole duel: invitation, five rounds, result, leaderboard", async () => {
  const alice = await TestPlayer.arrive("Alice");
  const id = await alice.createDuel("web");
  await alice.connect(id);
  await alice.sees({ phase: "waiting", isHost: true, opponent: null });

  const bob = await (await TestPlayer.arrive("Bob")).connect(id);
  await vi.waitFor(() =>
    expect(bob.messages).toEqual([{ type: "invitation", host: "Alice", topic: "The web" }]),
  );
  bob.send({ type: "join", name: "  Bob  " });
  await bob.sees({ phase: "waiting", isHost: false, opponent: { name: "Alice" } });
  await alice.sees({ opponent: { name: "Bob" } });

  alice.send({ type: "start" });
  await bob.sees({ phase: "countdown", round: -1 });
  await pass(id, 3_000, alice, bob);

  for (let round = 0; round < ROUNDS; round++) {
    await bob.sees({ phase: "question", round });
    const correct = await correctOption(id);
    alice.send({ type: "answer", round, option: correct });
    await bob.sees({ opponent: { answered: true } });
    bob.send({ type: "answer", round, option: (correct + 1) % 4 });
    if (round < ROUNDS - 1) {
      await bob.sees({ phase: "reveal", round });
      await pass(id, REVEAL_TIME, alice, bob);
    }
  }

  await alice.sees({ phase: "finished", result: { outcome: "won", reason: "score" } });
  await bob.sees({ phase: "finished", result: { outcome: "lost", reason: "score" } });
  const points = alice.view.you.score;
  expect(points).toBeGreaterThan(ROUNDS * 145);
  expect(bob.view.closed).toHaveLength(ROUNDS);

  await wakeUp(id);
  expect(await savedResults(id)).toEqual([
    { name: "Alice", outcome: "won", points },
    { name: "Bob", outcome: "lost", points: 0 },
  ]);
  const { leaders } = await (await api("/api/home")).json<{ leaders: unknown[] }>();
  expect(leaders).toContainEqual({ name: "Alice", wins: 1, duels: 1, points });
});

describe("time", () => {
  test("an answer that misses the deadline is refused even if the alarm is late", async () => {
    const { id, alice } = await startedDuel();
    const option = await correctOption(id);
    await age(id, QUESTION_TIME);
    await alice.ping();
    alice.send({ type: "answer", round: 0, option });
    await alice.sees({ phase: "reveal", you: { score: 0 }, closed: [{ you: null }] });
  });

  test("a round that nobody answers closes on its own", async () => {
    const { id, alice, bob } = await startedDuel();
    await pass(id, QUESTION_TIME, alice, bob);
    await alice.sees({ phase: "reveal", closed: [{ you: null, opponent: null }] });
  });
});

describe("connection", () => {
  test("a player who comes back finds the same round, clock and answer", async () => {
    const { id, alice, bob } = await startedDuel();
    const option = await correctOption(id);
    bob.send({ type: "answer", round: 0, option });
    await bob.sees({ yourAnswer: option });
    bob.disconnect();
    await vi.waitFor(() => expect(alice.view.opponent?.forfeitsIn).toBeGreaterThan(GRACE - 1_000));

    await pass(id, 8_000, alice);
    await bob.connect(id);
    await bob.sees({ phase: "question", round: 0, yourAnswer: option });
    expect(bob.view.timeLeft).toBeLessThanOrEqual(QUESTION_TIME - 8_000);
    await alice.sees({ opponent: { answered: true, forfeitsIn: null } });

    await pass(id, GRACE - 8_000, alice, bob);
    await alice.sees({ phase: "reveal" });
  });

  test("a player who stays away loses, and the result is saved", async () => {
    const { id, alice, bob } = await startedDuel();
    bob.disconnect();
    await vi.waitFor(() => expect(alice.view.opponent?.forfeitsIn).not.toBeNull());
    await pass(id, GRACE, alice);
    await alice.sees({ phase: "finished", result: { outcome: "won", reason: "disconnected" } });
    await wakeUp(id);
    expect(await savedResults(id)).toMatchObject([{ outcome: "won" }, { outcome: "lost" }]);
  });

  test("a connection that went silent without closing counts as lost", async () => {
    const { id, alice } = await startedDuel();
    const nextCheck = await runInDurableObject(roomOf(id), (_, ctx) => ctx.storage.getAlarm());
    expect(nextCheck).toBeLessThanOrEqual(Date.now() + 5_000);
    await pass(id, SILENCE_LIMIT, alice);
    await vi.waitFor(() => expect(alice.view.opponent?.forfeitsIn).toBeGreaterThan(GRACE - 1_000));
    await alice.sees({ you: { forfeitsIn: null } });
  });

  test("a duel that both left is not saved", async () => {
    const { id, alice, bob } = await startedDuel();
    alice.disconnect();
    bob.disconnect();
    await vi.waitFor(async () => {
      const players = (await storedDuel(id))?.players ?? [];
      expect(players.map(({ absentSince }) => absentSince)).not.toContain(null);
    });
    await pass(id, GRACE);
    expect((await storedDuel(id))?.result).toEqual({ winner: null, reason: "abandoned" });
    // Nothing is left to do but to delete the room in an hour.
    const nextWakeUp = await runInDurableObject(roomOf(id), (_, ctx) => ctx.storage.getAlarm());
    expect(nextWakeUp).toBeGreaterThan(Date.now() + 50 * 60_000);
    expect(await savedResults(id)).toEqual([]);
  });

  test("the newest tab takes over, and the player is not marked as absent", async () => {
    const { id, alice, bob } = await startedDuel();
    const secondTab = await bob.inAnotherTab().connect(id);
    await secondTab.sees({ phase: "question" });
    await vi.waitFor(() => expect(bob.closeCode).toBe(CLOSE.replaced));
    await wakeUp(id);
    await alice.sees({ opponent: { forfeitsIn: null } });
  });

  test.each(["hibernate", "close"] as const)(
    "a room evicted mid-question (sockets: %s) goes on from storage",
    async (webSockets) => {
      const { id, alice, bob } = await startedDuel();
      const option = await correctOption(id);
      alice.send({ type: "answer", round: 0, option });
      await bob.sees({ opponent: { answered: true } });

      await evictDurableObject(roomOf(id), { webSockets });
      if (webSockets === "close") {
        await alice.connect(id);
        await bob.connect(id);
      }
      bob.send({ type: "answer", round: 0, option });
      await alice.sees({ phase: "reveal", closed: [{ you: { option }, opponent: { option } }] });
    },
  );
});

describe("the door", () => {
  test("the host cannot start against a guest whose connection has died", async () => {
    const alice = await TestPlayer.arrive("Alice");
    const id = await alice.createDuel();
    await alice.connect(id);
    const bob = await (await TestPlayer.arrive("Bob")).connect(id);
    bob.send({ type: "join", name: "Bob" });
    await alice.sees({ opponent: { name: "Bob", forfeitsIn: null } });

    await age(id, SILENCE_LIMIT);
    await alice.ping();
    alice.send({ type: "start" });
    await vi.waitFor(() => expect(alice.view.opponent?.forfeitsIn).not.toBeNull());
    expect(alice.view.phase).toBe("waiting");
  });

  test("a third person is turned away", async () => {
    const { id } = await startedDuel();
    const carol = await (await TestPlayer.arrive("Carol")).connect(id);
    await vi.waitFor(() => expect(carol.closeCode).toBe(CLOSE.full));
  });

  test("whoever is still reading the invitation when the seat is taken is told so", async () => {
    const alice = await TestPlayer.arrive("Alice");
    const id = await alice.createDuel();
    const bob = await (await TestPlayer.arrive("Bob")).connect(id);
    const carol = await (await TestPlayer.arrive("Carol")).connect(id);
    bob.send({ type: "join", name: "Bob" });
    await bob.sees({ phase: "waiting" });
    await vi.waitFor(() => expect(carol.closeCode).toBe(CLOSE.full));
  });

  test("a malformed message closes the connection that sent it", async () => {
    const { alice, bob } = await startedDuel();
    bob.send('{"type":"answer","round":"0"}');
    await vi.waitFor(() => expect(bob.closeCode).toBe(1008));
    await alice.sees({ phase: "question" });
  });

  test("a deleted or invented duel is reported as gone", async () => {
    const carol = await TestPlayer.arrive("Carol");
    for (const id of [env.DUELS.newUniqueId().toString(), "0".repeat(64)]) {
      await carol.connect(id);
      await vi.waitFor(() => expect(carol.closeCode).toBe(CLOSE.gone));
    }
  });
});

describe("after the end", () => {
  test("a result is saved exactly once, even if the database was down", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { id, alice, bob } = await startedDuel();
    await env.DB.exec("ALTER TABLE results RENAME TO broken");
    bob.send({ type: "leave" });
    await alice.sees({ phase: "finished", result: { outcome: "won", reason: "left" } });
    await wakeUp(id);
    expect((await storedDuel(id))?.saved).toBe(false);
    expect(log).toHaveBeenCalled();

    await env.DB.exec("ALTER TABLE broken RENAME TO results");
    await wakeUp(id);
    expect((await storedDuel(id))?.saved).toBe(true);

    // As if the reply of the database had been lost.
    await runInDurableObject(roomOf(id), (_, { storage }) => {
      storage.kv.put("duel", { ...storage.kv.get<object>("duel"), saved: false });
      return storage.setAlarm(Date.now() + 60_000);
    });
    await wakeUp(id);
    expect((await storedDuel(id))?.saved).toBe(true);
    expect(await savedResults(id)).toHaveLength(2);
    log.mockRestore();
  });

  test("a rematch is one new room with other questions", async () => {
    const { id, alice, bob } = await startedDuel("numbers");
    bob.send({ type: "leave" });
    await alice.sees({ phase: "finished" });
    alice.send({ type: "rematch" });
    bob.send({ type: "rematch" });
    await bob.sees({ rematch: { byYou: false } });
    await alice.sees({ rematch: { byYou: true, id: bob.view.rematch?.id } });

    const rematchId = alice.view.rematch?.id ?? "";
    const texts = async (duelId: string) =>
      (await storedDuel(duelId))?.questions.map(({ text }) => text) ?? [];
    const first = await texts(id);
    const second = await texts(rematchId);
    expect(second).toHaveLength(ROUNDS);
    expect(second.filter((text) => first.includes(text))).toEqual([]);

    await bob.connect(rematchId);
    await vi.waitFor(() => expect(bob.messages[0]).toMatchObject({ host: "Alice" }));
  });

  test("an old room deletes itself and tells whoever is still there", async () => {
    const { id, alice, bob } = await startedDuel();
    bob.send({ type: "leave" });
    await alice.sees({ phase: "finished" });
    await wakeUp(id);
    await pass(id, 60 * 60_000, alice);
    await vi.waitFor(() => expect(alice.closeCode).toBe(CLOSE.gone));
    expect(await storedDuel(id)).toBeUndefined();
  });
});
