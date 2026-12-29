import { useCallback, useEffect, useRef, useState } from "react";
import {
  CLOSE,
  type Command,
  type DuelView,
  type Invitation,
  PING_EVERY,
  type ServerMessage,
  SILENCE_LIMIT,
} from "../protocol";

const RECONNECT_AFTER = 1_000;

export type DuelState =
  | { status: "connecting" }
  | { status: "invited"; invitation: Invitation }
  | { status: "seated"; view: DuelView; endsAt: number }
  | { status: "closed"; code: number };

/** Keeps the socket of one duel alive and turns what it says into state. */
export function useDuel(id: string) {
  const [state, setState] = useState<DuelState>({ status: "connecting" });
  const [online, setOnline] = useState(false);
  const [pick, setPick] = useState<{ round: number; option: number } | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  /** The last answer, and the socket it went out on: null if none was open. */
  const pickRef = useRef<{ round: number; option: number; sentOn: WebSocket | null } | null>(null);

  /** Returns the socket the command went out on, or null when there is no open one. */
  const send = useCallback((command: Command) => {
    const socket = socketRef.current;
    if (socket?.readyState !== WebSocket.OPEN) return null;
    socket.send(JSON.stringify(command));
    return socket;
  }, []);

  const answer = useCallback(
    (round: number, option: number) => {
      setPick({ round, option });
      pickRef.current = { round, option, sentOn: send({ type: "answer", round, option }) };
    },
    [send],
  );

  useEffect(() => {
    let reconnect = 0;
    let lastHeard = 0;

    const receive = (message: ServerMessage, socket: WebSocket) => {
      if (message.type === "invitation") {
        return setState({ status: "invited", invitation: message });
      }
      setState({ status: "seated", view: message, endsAt: performance.now() + message.timeLeft });
      // An answer picked while offline goes out now. On the socket it went out on, it is only
      // still on its way, and a view sent before it arrived must not send it again.
      const picked = pickRef.current;
      if (
        message.phase === "question" &&
        picked?.round === message.round &&
        message.yourAnswer === null &&
        picked.sentOn !== socket
      ) {
        picked.sentOn = send({ type: "answer", round: picked.round, option: picked.option });
      }
    };

    const connect = () => {
      const socket = new WebSocket(`/api/duels/${id}/socket`);
      socketRef.current = socket;
      lastHeard = performance.now();
      socket.onopen = () => {
        setOnline(true);
        socket.send("ping");
      };
      socket.onmessage = ({ data }) => {
        lastHeard = performance.now();
        if (data !== "pong") receive(JSON.parse(data), socket);
      };
      socket.onclose = ({ code }) => {
        const final = Object.values<number>(CLOSE).includes(code);
        if (final) setState({ status: "closed", code });
        else disconnect();
      };
    };

    const disconnect = () => {
      setOnline(false);
      const socket = socketRef.current;
      if (socket) socket.onopen = socket.onmessage = socket.onclose = null;
      socket?.close();
      window.clearTimeout(reconnect);
      reconnect = window.setTimeout(connect, RECONNECT_AFTER);
    };

    // A lost network closes nothing: the only sign is that the pongs stop.
    const heartbeat = window.setInterval(() => {
      const socket = socketRef.current;
      if (performance.now() - lastHeard > SILENCE_LIMIT) disconnect();
      else if (socket?.readyState === WebSocket.OPEN) socket.send("ping");
    }, PING_EVERY);

    connect();
    return () => {
      disconnect();
      window.clearTimeout(reconnect);
      window.clearInterval(heartbeat);
    };
  }, [id, send]);

  return { state, online, pick, send, answer };
}
