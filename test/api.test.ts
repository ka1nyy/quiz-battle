import { env } from "cloudflare:test";
import { expect, test, vi } from "vitest";
import { cleanName, parseCommand } from "../src/protocol";
import { pickQuestions } from "../src/worker/questions";
import { leaderboard } from "../src/worker/results";
import { api, storedDuel, TestPlayer } from "./table";

const create = (body: string, headers: Record<string, string>) =>
  api("/api/duels", { method: "POST", body, headers });

test("a session is one HttpOnly cookie, given once", async () => {
  const first = await api("/api/session", { method: "POST" });
  const cookie = first.headers.get("Set-Cookie") ?? "";
  expect(cookie).toMatch(/^player=[0-9a-f-]{36}; Path=\/; HttpOnly; SameSite=Lax;.*; Secure$/);
  const second = await api("/api/session", {
    method: "POST",
    headers: { Cookie: cookie.split(";")[0] ?? "" },
  });
  expect(second.headers.get("Set-Cookie")).toBeNull();
});

test("another site can neither create a duel nor open a socket", async () => {
  const { cookie } = await TestPlayer.arrive("Alice");
  const foreign = { Cookie: cookie, Origin: "https://evil.test" };
  expect((await create('{"topic":"space","name":"A"}', foreign)).status).toBe(403);
  const socket = await api(`/api/duels/${env.DUELS.newUniqueId()}/socket`, {
    headers: { ...foreign, Upgrade: "websocket" },
  });
  expect(socket.status).toBe(403);
});

test("a duel needs a session, a name and a known topic", async () => {
  expect((await create('{"topic":"space","name":"A"}', {})).status).toBe(401);
  const { cookie } = await TestPlayer.arrive("Alice");
  for (const body of ["", "null", "[]", '{"topic":"space"}', '{"topic":"toString","name":"A"}']) {
    expect((await create(body, { Cookie: cookie })).status, body).toBe(400);
  }
});

test("a room does not learn the cookie that a player is recognised by", async () => {
  const alice = await TestPlayer.arrive("Alice");
  const duel = await storedDuel(await alice.createDuel());
  expect(duel?.players[0]?.id).toMatch(/^[0-9a-f]{64}$/);
});

test("one address cannot create duels without end", async () => {
  const { cookie } = await TestPlayer.arrive("Alice");
  const from = { Cookie: cookie, "CF-Connecting-IP": "203.0.113.7" };
  const statuses: number[] = [];
  for (let attempt = 0; attempt < 21; attempt++) {
    statuses.push((await create('{"topic":"space","name":"A"}', from)).status);
  }
  expect(statuses.filter((status) => status === 201)).toHaveLength(20);
  expect(statuses.at(-1)).toBe(429);
});

test("names are trimmed, and invisible characters are removed", () => {
  expect(cleanName("  Alice \n B ")).toBe("Alice B");
  expect(cleanName("Ali\u202Ece")).toBe("Alice");
  expect(cleanName("Мөлдір")).toBe("Мөлдір");
  for (const bad of ["", " \u200B ", "x".repeat(21), 7, null]) expect(cleanName(bad)).toBeNull();
});

test("only well-formed commands get through", () => {
  expect(parseCommand('{"type":"answer","round":1,"option":2,"points":999}')).toEqual({
    type: "answer",
    round: 1,
    option: 2,
  });
  for (const raw of [
    "",
    "null",
    "[]",
    '{"type":"win"}',
    '{"type":"answer","round":1.5,"option":0}',
    '{"type":"join","name":" "}',
    `{"type":"start","padding":"${"x".repeat(500)}"}`,
  ]) {
    expect(parseCommand(raw), raw).toBeNull();
  }
  expect(parseCommand(new ArrayBuffer(4))).toBeNull();
});

test("questions are drawn without repeats, and options are shuffled with the answer", () => {
  const positions = new Set<number>();
  for (let draw = 0; draw < 100; draw++) {
    const { questions } = pickQuestions("numbers", 5, []);
    expect(new Set(questions.map(({ text }) => text)).size).toBe(5);
    const prime = questions.find(({ text }) => text === "Which of these numbers is prime?");
    if (prime) {
      expect(prime.options[prime.correct]).toBe("97");
      positions.add(prime.correct);
    }
  }
  expect(positions.size).toBeGreaterThan(1);
});

test("the leaderboard counts 30 days and shows the latest name", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2031-05-31T12:00:00Z") });
  const row = env.DB.prepare("INSERT INTO results VALUES (?, ?, ?, ?, ?, ?)");
  const day = (date: number) => Date.UTC(2031, 4, date);
  await env.DB.batch([
    row.bind("d1", "p1", "Old name", "won", 500, day(10)),
    row.bind("d2", "p1", "New name", "won", 400, day(20)),
    row.bind("d1", "p2", "Rival", "lost", 450, day(10)),
    row.bind("d2", "p2", "Rival", "lost", 0, day(20)),
    row.bind("d0", "p2", "Rival", "won", 999, day(1) - 1),
  ]);
  expect(await leaderboard(env.DB)).toEqual([
    { name: "New name", wins: 2, duels: 2, points: 900 },
    { name: "Rival", wins: 0, duels: 2, points: 450 },
  ]);
  vi.useRealTimers();
});
