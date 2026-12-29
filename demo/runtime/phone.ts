/**
 * One phone on the demo page: a player, a network line, and the sockets its page has opened. The
 * page in the phone gets `socketClass()` in place of `WebSocket`, and the rest of it is the client.
 */
import type { Command } from "../../src/protocol";
import type { Cloud } from "./cloud";
import { ClientEnd, type Line } from "./network";

const SOCKET_PATH = /\/api\/duels\/([0-9a-f]{64})\/socket$/;

export class Phone {
  readonly line: Line = { cut: false, latency: 60 };
  /** Called with every message from the server, after the page in the phone got it. */
  onMessage: (data: string) => void = () => {};
  private sockets: ClientEnd[] = [];

  constructor(
    readonly playerId: string,
    /** How the server log names this phone. */
    readonly label: string,
    private readonly cloud: Cloud,
  ) {}

  /** Takes the place of WebSocket in the page of this phone. */
  socketClass(): new (url: string) => ClientEnd {
    const phone = this;
    return class PhoneSocket extends ClientEnd {
      constructor(url: string) {
        super();
        phone.dial(this, url);
      }
    };
  }

  /** Sends a command over the newest open socket, as a tap on the screen would. */
  send(command: Command): void {
    const socket = this.sockets.findLast((each) => each.readyState === ClientEnd.OPEN);
    socket?.send(JSON.stringify(command));
  }

  /** The connection breaks at both ends at once, and the page in the phone reconnects. */
  drop(): void {
    for (const socket of this.sockets) socket.link?.drop();
  }

  /** The page is gone. The browser sends a close frame if the line lets it through. */
  shutDown(): void {
    for (const socket of this.sockets) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close(1001);
    }
    this.sockets = [];
  }

  private dial(socket: ClientEnd, url: string): void {
    this.sockets = this.sockets.filter((each) => each.readyState !== ClientEnd.CLOSED);
    this.sockets.push(socket);
    socket.listener = (data) => this.onMessage(data);
    const duelId = url.match(SOCKET_PATH)?.[1] ?? "";
    this.cloud.room(duelId).connect(socket, this.line, this.playerId, this.label);
  }
}
