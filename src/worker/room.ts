/**
 * One duel, one Durable Object. It connects the rules in duel.ts to sockets, storage and alarms.
 *
 * The duel is not kept in memory. Every event reads it, changes it and writes it back without an
 * `await` in between, so two events cannot interleave and an eviction loses nothing. The runtime
 * holds outgoing messages until the write is durable, so no player sees a state that can be lost.
 */
import { DurableObject } from "cloudflare:workers";
import { CLOSE, type Invitation, parseCommand, SILENCE_LIMIT } from "../protocol";
import type { Duel } from "./duel";
import * as rules from "./duel";
import { pickQuestions } from "./questions";
import { saveResult } from "./results";

/** How often a room in play looks for connections that died without a close event. */
const PRESENCE_CHECK = 5_000;
const SAVE_RETRY = 30_000;

interface Connection {
  playerId: string;
  openedAt: number;
}

const connectionOf = (socket: WebSocket) => socket.deserializeAttachment() as Connection;

export class DuelRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // The runtime answers by itself, so pings do not wake a hibernating room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create(topicId: string, host: { id: string; name: string }, avoid: string[] = []) {
    const now = Date.now();
    const { topic, questions } = pickQuestions(topicId, rules.ROUNDS, avoid);
    await this.commit(rules.createDuel(topic, questions, host, now), now);
  }

  override async fetch(request: Request): Promise<Response> {
    const { 0: client, 1: server } = new WebSocketPair();
    await this.enter(server, request.headers.get("X-Player-Id") as string);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Seats the server end of a socket, or closes it with the reason. The demo page calls it too. */
  async enter(socket: WebSocket, playerId: string): Promise<void> {
    const now = Date.now();
    const duel = this.load();
    if (!duel) return refuse(socket, CLOSE.gone);
    const mayEnter = rules.isPlayer(duel, playerId) || rules.hasFreeSeat(duel);
    if (!mayEnter) return refuse(socket, CLOSE.full);

    for (const old of this.ctx.getWebSockets(playerId)) old.close(CLOSE.replaced);
    this.ctx.acceptWebSocket(socket, [playerId]);
    socket.serializeAttachment({ playerId, openedAt: now } satisfies Connection);
    this.catchUp(duel, now);
    await this.commit(duel, now);
  }

  override async webSocketMessage(socket: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    const command = parseCommand(raw);
    if (!command) return socket.close(1008, "malformed message");
    const duel = this.load();
    if (!duel) return socket.close(CLOSE.gone);
    const { playerId } = connectionOf(socket);

    // The alarm for a deadline may still be on its way when a message that missed it arrives.
    this.catchUp(duel, now);
    switch (command.type) {
      case "join":
        rules.join(duel, playerId, command.name);
        break;
      case "start":
        rules.start(duel, playerId, now);
        break;
      case "answer":
        rules.answer(duel, playerId, command.round, command.option, now);
        break;
      case "leave":
        rules.leave(duel, playerId, now);
        break;
      case "rematch":
        return this.offerRematch(duel, playerId);
    }
    await this.commit(duel, now);
  }

  override async webSocketClose(): Promise<void> {
    const duel = this.load();
    if (!duel) return;
    const now = Date.now();
    this.catchUp(duel, now);
    await this.commit(duel, now);
  }

  override async alarm(): Promise<void> {
    const duel = this.load();
    if (!duel) return;
    const now = Date.now();
    if (needsSaving(duel)) return this.save(duel);
    if (rules.isExpired(duel, now)) {
      for (const socket of this.ctx.getWebSockets()) socket.close(CLOSE.gone);
      return this.ctx.storage.deleteAll();
    }
    this.catchUp(duel, now);
    await this.commit(duel, now);
  }

  private load(): Duel | undefined {
    return this.ctx.storage.kv.get<Duel>("duel");
  }

  private catchUp(duel: Duel, now: number): void {
    rules.markPresence(duel, this.presentPlayers(now), now);
    rules.advance(duel, now);
  }

  private async commit(duel: Duel, now: number): Promise<void> {
    this.ctx.storage.kv.put("duel", duel);
    this.broadcast(duel, now);
    await this.ctx.storage.setAlarm(nextWakeUp(duel, now));
  }

  /** A phone that lost its network sends no close event, so silence counts as absence too. */
  private presentPlayers(now: number): Set<string> {
    const present = new Set<string>();
    for (const socket of this.openSockets()) {
      const { playerId, openedAt } = connectionOf(socket);
      const pingedAt = this.ctx.getWebSocketAutoResponseTimestamp(socket)?.getTime() ?? 0;
      if (now - Math.max(openedAt, pingedAt) < SILENCE_LIMIT) present.add(playerId);
    }
    return present;
  }

  private broadcast(duel: Duel, now: number): void {
    for (const socket of this.openSockets()) {
      const { playerId } = connectionOf(socket);
      if (rules.isPlayer(duel, playerId)) {
        socket.send(JSON.stringify(rules.viewFor(duel, playerId, now)));
      } else if (rules.hasFreeSeat(duel)) {
        socket.send(JSON.stringify(invitationTo(duel)));
      } else {
        socket.close(CLOSE.full);
      }
    }
  }

  private openSockets(): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
  }

  private async offerRematch(duel: Duel, playerId: string): Promise<void> {
    const player = duel.players.find((each) => each.id === playerId);
    if (duel.phase !== "finished" || duel.rematch || !player) return;
    const id = this.env.DUELS.newUniqueId();
    const played = duel.questions.map((question) => question.text);
    await this.env.DUELS.get(id).create(duel.topicId, player, played);

    // The other player may have offered one while the new room was being created.
    const latest = this.load();
    if (!latest || latest.rematch) return;
    latest.rematch = { id: id.toString(), host: playerId };
    await this.commit(latest, Date.now());
  }

  private async save(duel: Duel): Promise<void> {
    try {
      await saveResult(this.env.DB, this.ctx.id.toString(), duel);
    } catch (error) {
      console.error("could not save the result, will retry", error);
      return this.ctx.storage.setAlarm(Date.now() + SAVE_RETRY);
    }
    const latest = this.load();
    if (latest) await this.commit({ ...latest, saved: true }, Date.now());
  }
}

/** A browser cannot read the HTTP status of a refused socket, only a close code. */
export function refuseSocket(code: number): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  refuse(server, code);
  return new Response(null, { status: 101, webSocket: client });
}

function refuse(socket: WebSocket, code: number): void {
  socket.accept();
  socket.close(code);
}

const needsSaving = (duel: Duel) =>
  duel.phase === "finished" && !duel.saved && duel.result?.reason !== "abandoned";

function nextWakeUp(duel: Duel, now: number): number {
  if (needsSaving(duel)) return now;
  const next = rules.nextEventAt(duel);
  return rules.inPlay(duel) ? Math.min(next, now + PRESENCE_CHECK) : next;
}

const invitationTo = (duel: Duel): Invitation => ({
  type: "invitation",
  host: duel.players[0]?.name ?? "",
  topic: duel.topic,
});
