/** Players for the tests: real cookies, real sockets, and a way to let time pass in a room. */
import { env, runDurableObjectAlarm, runInDurableObject, SELF } from "cloudflare:test";
import { expect, vi } from "vitest";
import type { Command, DuelView, ServerMessage } from "../src/protocol";
import type { Duel } from "../src/worker/duel";

export const ORIGIN = "https://quiz.test";

export const api = (path: string, init: RequestInit & { headers?: Record<string, string> } = {}) =>
  SELF.fetch(ORIGIN + path, { ...init, headers: { Origin: ORIGIN, ...init.headers } });

export class TestPlayer {
  messages: ServerMessage[] = [];
  closeCode: number | null = null;
  private socket: WebSocket | null = null;
  private pongs = 0;

  private constructor(
    readonly name: string,
    readonly cookie: string,
  ) {}

  static async arrive(name: string): Promise<TestPlayer> {
    const response = await api("/api/session", { method: "POST" });
    const cookie = response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
    return new TestPlayer(name, cookie);
  }

  inAnotherTab(): TestPlayer {
    return new TestPlayer(this.name, this.cookie);
  }

  async createDuel(topic = "space"): Promise<string> {
    const response = await api("/api/duels", {
      method: "POST",
      headers: { Cookie: this.cookie },
      body: JSON.stringify({ topic, name: this.name }),
    });
    expect(response.status).toBe(201);
    return (await response.json<{ id: string }>()).id;
  }

  async connect(duelId: string): Promise<this> {
    const response = await api(`/api/duels/${duelId}/socket`, {
      headers: { Upgrade: "websocket", Cookie: this.cookie },
    });
    const socket = response.webSocket;
    if (!socket) throw new Error(`no socket: HTTP ${response.status}`);
    this.messages = [];
    this.closeCode = null;
    this.socket = socket;
    socket.addEventListener("message", ({ data }) => {
      if (data === "pong") this.pongs += 1;
      else this.messages.push(JSON.parse(data as string));
    });
    socket.addEventListener("close", ({ code }) => {
      this.closeCode = code;
    });
    socket.accept();
    return this;
  }

  send(command: Command | string): void {
    this.socket?.send(typeof command === "string" ? command : JSON.stringify(command));
  }

  disconnect(): void {
    this.socket?.close(1000);
    this.socket = null;
  }

  async ping(): Promise<void> {
    const before = this.pongs;
    this.send("ping");
    await vi.waitFor(() => expect(this.pongs).toBeGreaterThan(before));
  }

  get view(): DuelView {
    const last = this.messages.at(-1);
    if (last?.type !== "duel") throw new Error(`${this.name} does not see the duel`);
    return last;
  }

  /** Waits until this player is shown a duel that looks like `expected`. */
  sees(expected: object): Promise<void> {
    return vi.waitFor(() => expect(this.view).toMatchObject(expected));
  }
}

const roomOf = (duelId: string) => env.DUELS.get(env.DUELS.idFromString(duelId));

export const storedDuel = (duelId: string) =>
  runInDurableObject(roomOf(duelId), (_, { storage }) => storage.kv.get<Duel>("duel"));

/** Moves everything the room remembers into the past. The clock itself stays real. */
export async function age(duelId: string, milliseconds: number): Promise<void> {
  await runInDurableObject(roomOf(duelId), (_, ctx) => {
    const duel = ctx.storage.kv.get<Duel>("duel");
    if (!duel) throw new Error("no duel to age");
    duel.deadline -= milliseconds;
    for (const player of duel.players) {
      if (player.absentSince !== null) player.absentSince -= milliseconds;
    }
    ctx.storage.kv.put("duel", duel);
    for (const socket of ctx.getWebSockets()) {
      const connection = socket.deserializeAttachment();
      socket.serializeAttachment({ ...connection, openedAt: connection.openedAt - milliseconds });
    }
  });
}

export const wakeUp = (duelId: string) => runDurableObjectAlarm(roomOf(duelId));

/** Lets time pass. Players in `online` keep pinging, and everybody else is silent. */
export async function pass(duelId: string, milliseconds: number, ...online: TestPlayer[]) {
  await age(duelId, milliseconds);
  await Promise.all(online.map((player) => player.ping()));
  await wakeUp(duelId);
}

export async function startedDuel(topic?: string) {
  const [alice, bob] = await Promise.all([TestPlayer.arrive("Alice"), TestPlayer.arrive("Bob")]);
  const id = await alice.createDuel(topic);
  await alice.connect(id);
  await bob.connect(id);
  bob.send({ type: "join", name: "Bob" });
  await alice.sees({ opponent: { name: "Bob", forfeitsIn: null } });
  alice.send({ type: "start" });
  await alice.sees({ phase: "countdown" });
  await pass(id, 3_000);
  await Promise.all([alice, bob].map((player) => player.sees({ phase: "question", round: 0 })));
  return { id, alice, bob };
}

export async function correctOption(duelId: string): Promise<number> {
  const duel = await storedDuel(duelId);
  const question = duel?.questions[duel.round];
  if (!question) throw new Error("no open question");
  return question.correct;
}

export const savedResults = async (duelId: string) =>
  (
    await env.DB.prepare(
      "SELECT name, outcome, points FROM results WHERE duel_id = ? ORDER BY name",
    )
      .bind(duelId)
      .all()
  ).results;
