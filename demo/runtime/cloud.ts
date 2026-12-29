/**
 * The Durable Object runtime, in a tab. A room here is the real DuelRoom from room.ts, given
 * storage, alarms and sockets that live in memory, and fed one event at a time. That is stricter
 * than the runtime, which lets the next event in while a handler waits on another object or on D1.
 */
import { parseCommand } from "../../src/protocol";
import type { Duel } from "../../src/worker/duel";
import { DuelRoom } from "../../src/worker/room";
import { describeChange } from "./changes";
import { ClientEnd, type Line, Link, type ServerEnd } from "./network";

export interface LogEntry {
  /** Counts up from 1 across all rooms. */
  seq: number;
  at: number;
  /** What happened to the room, such as a message or an alarm. */
  event: string;
  changes: string[];
}

interface Row {
  duelId: string;
  playerId: string;
}

const randomId = () =>
  [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");

const clone = <T>(value: T): T => structuredClone(value);

export const UNCHANGED = "nothing changed";

export class Cloud {
  readonly results: Row[] = [];
  onLog: (entry: LogEntry) => void = () => {};
  private readonly rooms = new Map<string, RoomHost>();
  private logged = 0;

  readonly env = {
    DUELS: {
      newUniqueId: () => {
        const id = randomId();
        return { toString: () => id };
      },
      get: (id: { toString(): string }) => ({
        create: (...args: Parameters<DuelRoom["create"]>) =>
          this.room(id.toString()).run("create() called", (room) => room.create(...args)),
      }),
    },
    DB: {
      prepare: () => ({ bind: (...values: unknown[]) => values }),
      batch: async (rows: unknown[][]) => {
        for (const [duelId, playerId] of rows as string[][]) {
          const known = this.results.some(
            (row) => row.duelId === duelId && row.playerId === playerId,
          );
          if (!known && duelId && playerId) this.results.push({ duelId, playerId });
        }
        return [];
      },
    },
  };

  room(id: string): RoomHost {
    let room = this.rooms.get(id);
    if (!room) {
      room = new RoomHost(id, this);
      this.rooms.set(id, room);
    }
    return room;
  }

  async createDuel(topic: string, host: { id: string; name: string }): Promise<string> {
    const id = randomId();
    await this.room(id).run("create() called", (room) => room.create(topic, host));
    return id;
  }

  /** The stored duel, as the room would read it. For the opponent and for tests. */
  peek(id: string): Duel | undefined {
    return this.rooms.get(id)?.stored();
  }

  log(entry: Omit<LogEntry, "seq" | "at">): void {
    this.logged += 1;
    this.onLog({ seq: this.logged, at: Date.now(), ...entry });
  }
}

export class RoomHost {
  private readonly storage = new Map<string, unknown>();
  private sockets: { socket: ServerEnd; tags: string[] }[] = [];
  private readonly pingedAt = new WeakMap<ServerEnd, Date>();
  private autoResponse: { request: string; response: string } | null = null;
  private alarm: ReturnType<typeof setTimeout> | undefined;
  private queue = Promise.resolve();
  private instance: DuelRoom;

  private readonly state = {
    id: { toString: () => this.id },
    storage: {
      kv: {
        get: (key: string) => clone(this.storage.get(key)),
        put: (key: string, value: unknown) => void this.storage.set(key, clone(value)),
      },
      setAlarm: async (time: number) => {
        clearTimeout(this.alarm);
        this.alarm = setTimeout(
          () => void this.run("alarm", (room) => room.alarm(), false),
          Math.max(0, time - Date.now()),
        );
      },
      deleteAll: async () => {
        clearTimeout(this.alarm);
        this.storage.clear();
      },
    },
    acceptWebSocket: (socket: ServerEnd, tags: string[]) => {
      this.sockets.push({ socket, tags });
    },
    // As on Cloudflare, a closed socket drops out of the list.
    getWebSockets: (tag?: string) => {
      this.sockets = this.sockets.filter(({ socket }) => socket.readyState !== ClientEnd.CLOSED);
      return this.sockets
        .filter((each) => tag === undefined || each.tags.includes(tag))
        .map((each) => each.socket);
    },
    setWebSocketAutoResponse: (pair: { request: string; response: string }) => {
      this.autoResponse = pair;
    },
    getWebSocketAutoResponseTimestamp: (socket: ServerEnd) => this.pingedAt.get(socket) ?? null,
  };

  constructor(
    readonly id: string,
    private readonly cloud: Cloud,
  ) {
    this.instance = this.wake();
  }

  stored(): Duel | undefined {
    return clone(this.storage.get("duel") as Duel | undefined);
  }

  /** Throws away the object, as an eviction does. Storage, sockets and the alarm stay. */
  evict(): void {
    this.instance = this.wake();
    this.cloud.log({ event: "room evicted from memory", changes: [] });
  }

  /** One event at a time: the next one starts when the previous one has finished. */
  run(event: string, handle: (room: DuelRoom) => Promise<void>, always = true): Promise<void> {
    const done = this.queue.then(async () => {
      const before = this.stored();
      await handle(this.instance);
      const changes = describeChange(before, this.stored());
      // Alarms that change nothing, such as presence checks, would bury everything else.
      if (changes.length > 0) this.cloud.log({ event, changes });
      else if (always) this.cloud.log({ event, changes: [UNCHANGED] });
    });
    this.queue = done.catch((error: unknown) => {
      this.cloud.log({ event: `${event} failed: ${error}`, changes: [] });
    });
    return done;
  }

  connect(client: ClientEnd, line: Line, playerId: string, label: string): void {
    new Link(client, this.endpoint(playerId, label), line);
  }

  private endpoint(playerId: string, label: string) {
    const socket = (end: ServerEnd) => end as unknown as WebSocket;
    return {
      enter: (end: ServerEnd) => {
        void this.run(`${label} opened a socket`, (room) => room.enter(socket(end), playerId));
      },
      receive: (end: ServerEnd, data: string) => {
        if (data === this.autoResponse?.request) {
          // Answered by the runtime without waking the room, as on Cloudflare.
          this.pingedAt.set(end, new Date());
          end.send(this.autoResponse.response);
          return;
        }
        const command = parseCommand(data)?.type ?? "a malformed message";
        void this.run(`${label} sent ${command}`, (room) =>
          room.webSocketMessage(socket(end), data),
        );
      },
      closed: (_socket: ServerEnd, code: number) => {
        void this.run(`socket of ${label} closed, code ${code}`, () =>
          this.instance.webSocketClose(),
        );
      },
    };
  }

  private wake(): DuelRoom {
    const env = this.cloud.env as unknown as Env;
    return new DuelRoom(this.state as unknown as DurableObjectState, env);
  }
}
