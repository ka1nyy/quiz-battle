/**
 * Stands in for the `cloudflare:workers` module in the demo build, so the real room.ts runs in a
 * browser tab. It covers only what room.ts touches.
 */

export class DurableObject<E = unknown> {
  constructor(
    protected readonly ctx: DurableObjectState,
    protected readonly env: E,
  ) {}
}

class RequestResponsePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

// A global in the Workers runtime, and room.ts builds one in its constructor.
Object.assign(globalThis, { WebSocketRequestResponsePair: RequestResponsePair });
