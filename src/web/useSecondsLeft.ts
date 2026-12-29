import { useEffect, useState } from "react";

/** `endsAt` is a time of performance.now(), which a change of the device clock does not move. */
export function useSecondsLeft(endsAt: number): number {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 200);
    return () => clearInterval(timer);
  }, []);
  // Read at render: a time kept from the last tick would be up to 200 ms old when `endsAt` moves.
  return Math.max(0, Math.ceil((endsAt - performance.now()) / 1000));
}
