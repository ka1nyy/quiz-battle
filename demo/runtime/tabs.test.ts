import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DuelView } from "../../src/protocol";
import { Cloud } from "./cloud";
import { ABNORMAL, HANDSHAKE_TIMEOUT } from "./network";
import { channelSocketClass, serveOtherTabs } from "./tabs";

/** Two ends of one channel name, as two tabs of a browser have. Delivery is asynchronous. */
function channelPair() {
  const ends = [0, 1].map(() => ({
    onmessage: null as ((event: { data: unknown }) => void) | null,
    listeners: [] as ((event: { data: unknown }) => void)[],
    other: null as unknown as { deliver: (data: unknown) => void },
    postMessage(data: unknown) {
      const copy = structuredClone(data);
      setTimeout(() => this.other.deliver(copy), 0);
    },
    addEventListener(_: string, listener: (event: { data: unknown }) => void) {
      this.listeners.push(listener);
    },
    deliver(data: unknown) {
      this.onmessage?.({ data });
      for (const listener of this.listeners) listener({ data });
    },
    close() {},
  }));
  const [first, second] = ends as [(typeof ends)[0], (typeof ends)[0]];
  first.other = second;
  second.other = first;
  return [first, second].map((end) => end as unknown as BroadcastChannel) as [
    BroadcastChannel,
    BroadcastChannel,
  ];
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("a phone in another tab takes the free seat through the channel", async () => {
  const cloud = new Cloud();
  const [demoTab, otherTab] = channelPair();
  serveOtherTabs(cloud, demoTab);
  const id = await cloud.createDuel("space", { id: "host", name: "Max" });

  const Socket = channelSocketClass("friend", "the other tab", otherTab);
  const socket = new Socket(`/api/duels/${id}/socket`);
  const heard: string[] = [];
  socket.onmessage = ({ data }) => heard.push(data);
  await vi.advanceTimersByTimeAsync(200);
  expect(JSON.parse(heard[0] ?? "{}")).toMatchObject({ type: "invitation", host: "Max" });

  socket.send(JSON.stringify({ type: "join", name: "Aru" }));
  await vi.advanceTimersByTimeAsync(200);
  const view = JSON.parse(heard.at(-1) ?? "{}") as DuelView;
  expect(view.you.name).toBe("Aru");
  expect(cloud.peek(id)?.players.map(({ name }) => name)).toEqual(["Max", "Aru"]);

  Socket.closeAll();
  await vi.advanceTimersByTimeAsync(200);
  expect(cloud.peek(id)?.players[1]?.absentSince).not.toBeNull();
});

test("a demo tab without the duel stays silent, and the socket gives up", async () => {
  const [demoTab, otherTab] = channelPair();
  serveOtherTabs(new Cloud(), demoTab);
  const Socket = channelSocketClass("friend", "the other tab", otherTab);
  const socket = new Socket(`/api/duels/${"0".repeat(64)}/socket`);
  let closedWith = 0;
  socket.onclose = ({ code }) => {
    closedWith = code;
  };
  await vi.advanceTimersByTimeAsync(HANDSHAKE_TIMEOUT);
  expect(closedWith).toBe(ABNORMAL);
});
