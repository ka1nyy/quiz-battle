/**
 * A WebSocket between a phone and a room, both in the same tab. Each direction is a pipe with a
 * delay. A cut line drops everything in it and tells nobody, which is what a lift does to a phone.
 */

/** When an unanswered handshake fails. A browser waits longer; this keeps the demo quick. */
export const HANDSHAKE_TIMEOUT = 3_000;

/** A WebSocket close code for a connection that died without a close frame. */
export const ABNORMAL = 1006;

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

export interface Line {
  cut: boolean;
  /** One way, in milliseconds. */
  latency: number;
}

/** The side of the tab runtime that takes the server end of a connection. */
export interface Endpoint {
  enter(socket: ServerEnd): void;
  receive(socket: ServerEnd, data: string): void;
  closed(socket: ServerEnd, code: number): void;
}

/** Messages keep their order, and anything still on its way when the line is cut is lost. */
class Pipe {
  private last = 0;

  constructor(private readonly line: Line) {}

  carry(deliver: () => void): void {
    if (this.line.cut) return;
    const at = Math.max(this.last, Date.now() + this.line.latency);
    this.last = at;
    setTimeout(() => {
      if (!this.line.cut) deliver();
    }, at - Date.now());
  }
}

/** What the browser code sees: the part of the WebSocket API that useDuel.ts uses. */
export class ClientEnd {
  static readonly CONNECTING = CONNECTING;
  static readonly OPEN = OPEN;
  static readonly CLOSED = CLOSED;

  readyState = CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  /** Every message that reaches this end, for the opponent that plays by rules. */
  listener: ((data: string) => void) | null = null;
  link: Link | null = null;

  send(data: string): void {
    if (this.readyState === OPEN) this.link?.up(data);
  }

  close(code = 1005): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.link?.closedByClient(code);
  }

  opened(): void {
    if (this.readyState !== CONNECTING) return;
    this.readyState = OPEN;
    this.onopen?.();
  }

  deliver(data: string): void {
    if (this.readyState !== OPEN) return;
    this.listener?.(data);
    this.onmessage?.({ data });
  }

  closedWith(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code });
  }
}

/** What room.ts sees: the part of the Workers WebSocket that it uses. */
export class ServerEnd {
  readyState = OPEN;
  private attachment: unknown = null;

  constructor(private readonly link: Link) {}

  accept(): void {}

  send(data: string): void {
    if (this.readyState === OPEN) this.link.down(data);
  }

  close(code = 1005): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.link.closedByServer(code);
  }

  serializeAttachment(value: unknown): void {
    this.attachment = structuredClone(value);
  }

  deserializeAttachment(): unknown {
    return structuredClone(this.attachment);
  }
}

export class Link {
  readonly server = new ServerEnd(this);
  private readonly upward: Pipe;
  private readonly downward: Pipe;
  private handshake: ReturnType<typeof setTimeout> | undefined;
  /** Whether the room got this socket. One whose handshake was lost is unknown to it. */
  private entered = false;

  constructor(
    readonly client: ClientEnd,
    private readonly endpoint: Endpoint,
    line: Line,
  ) {
    client.link = this;
    this.upward = new Pipe(line);
    this.downward = new Pipe(line);
    this.handshake = setTimeout(() => {
      this.client.closedWith(ABNORMAL);
      this.upward.carry(() => this.serverLost(ABNORMAL));
    }, HANDSHAKE_TIMEOUT);
    this.upward.carry(() => {
      if (this.client.readyState === CLOSED) return;
      this.entered = true;
      // Queued before anything the room sends, so the browser sees the socket open first.
      this.downward.carry(() => {
        clearTimeout(this.handshake);
        this.client.opened();
      });
      this.endpoint.enter(this.server);
    });
  }

  up(data: string): void {
    this.upward.carry(() => {
      if (this.server.readyState === OPEN) this.endpoint.receive(this.server, data);
    });
  }

  down(data: string): void {
    this.downward.carry(() => this.client.deliver(data));
  }

  closedByClient(code: number): void {
    clearTimeout(this.handshake);
    this.upward.carry(() => this.serverLost(code));
  }

  closedByServer(code: number): void {
    this.downward.carry(() => this.client.closedWith(code));
  }

  /** The connection breaks at once, and both ends learn it without a close frame. */
  drop(): void {
    clearTimeout(this.handshake);
    this.client.closedWith(ABNORMAL);
    this.serverLost(ABNORMAL);
  }

  private serverLost(code: number): void {
    if (this.server.readyState === CLOSED) return;
    this.server.readyState = CLOSED;
    if (this.entered) this.endpoint.closed(this.server, code);
  }
}
