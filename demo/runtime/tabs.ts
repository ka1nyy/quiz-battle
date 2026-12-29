/**
 * A phone in another tab of the same browser. The room stays in the demo tab, and the sockets of
 * the other tab travel over a BroadcastChannel, which never leaves the browser.
 */
import type { Cloud } from "./cloud";
import { ABNORMAL, ClientEnd, HANDSHAKE_TIMEOUT, type Line } from "./network";

const CHANNEL = "quiz-battle-demo";
const SOCKET_PATH = /\/api\/duels\/([0-9a-f]{64})\/socket$/;

type TabMessage =
  | { kind: "open"; tab: string; conn: number; url: string; playerId: string; name: string }
  | { kind: "send"; tab: string; conn: number; data: string }
  | { kind: "close"; tab: string; conn: number; code: number }
  | { kind: "opened"; tab: string; conn: number }
  | { kind: "message"; tab: string; conn: number; data: string }
  | { kind: "closed"; tab: string; conn: number; code: number };

/** Runs in the demo tab: gives every socket of another tab a place in the room it asks for. */
export function serveOtherTabs(cloud: Cloud, channel = new BroadcastChannel(CHANNEL)): void {
  const line: Line = { cut: false, latency: 30 };
  const sockets = new Map<string, ClientEnd>();
  const post = (message: TabMessage) => channel.postMessage(message);

  channel.onmessage = ({ data }: MessageEvent<TabMessage>) => {
    const key = `${data.tab}/${data.conn}`;
    const { tab, conn } = data;
    if (data.kind === "open") {
      const duelId = data.url.match(SOCKET_PATH)?.[1] ?? "";
      // Another demo tab may hold this duel, and only that one may answer.
      if (!cloud.peek(duelId)) return;
      const socket = new ClientEnd();
      socket.onopen = () => post({ kind: "opened", tab, conn });
      socket.onmessage = (event) => post({ kind: "message", tab, conn, data: event.data });
      socket.onclose = ({ code }) => {
        sockets.delete(key);
        post({ kind: "closed", tab, conn, code });
      };
      sockets.set(key, socket);
      cloud.room(duelId).connect(socket, line, data.playerId, data.name);
    } else if (data.kind === "send") {
      sockets.get(key)?.send(data.data);
    } else if (data.kind === "close") {
      sockets.get(key)?.close(data.code);
      sockets.delete(key);
    }
  };
}

/** Runs in the other tab, in place of WebSocket. */
export function channelSocketClass(
  playerId: string,
  name: string,
  channel = new BroadcastChannel(CHANNEL),
) {
  const tab = crypto.randomUUID();
  const open = new Map<number, ChannelSocket>();
  let connections = 0;

  channel.addEventListener("message", ({ data }: MessageEvent<TabMessage>) => {
    if (data.tab !== tab) return;
    const socket = open.get(data.conn);
    if (data.kind === "opened") socket?.opened();
    else if (data.kind === "message") socket?.deliver(data.data);
    else if (data.kind === "closed") socket?.closedWith(data.code);
  });

  class ChannelSocket extends ClientEnd {
    /** For a closing tab, which closes its sockets as a browser does. */
    static closeAll(): void {
      for (const socket of open.values()) socket.close(1001);
    }

    private readonly conn = ++connections;
    private readonly handshake: ReturnType<typeof setTimeout>;

    constructor(url: string) {
      super();
      open.set(this.conn, this);
      // Nobody answers when the demo tab is gone: fail as an unanswered handshake does.
      this.handshake = setTimeout(() => this.closedWith(ABNORMAL), HANDSHAKE_TIMEOUT);
      channel.postMessage({ kind: "open", tab, conn: this.conn, url, playerId, name });
    }

    override send(data: string): void {
      if (this.readyState === ClientEnd.OPEN) {
        channel.postMessage({ kind: "send", tab, conn: this.conn, data });
      }
    }

    override close(code = 1005): void {
      if (this.readyState === ClientEnd.CLOSED) return;
      this.readyState = ClientEnd.CLOSED;
      open.delete(this.conn);
      clearTimeout(this.handshake);
      channel.postMessage({ kind: "close", tab, conn: this.conn, code });
    }

    override opened(): void {
      clearTimeout(this.handshake);
      super.opened();
    }

    override closedWith(code: number): void {
      open.delete(this.conn);
      clearTimeout(this.handshake);
      super.closedWith(code);
    }
  }
  return ChannelSocket;
}
