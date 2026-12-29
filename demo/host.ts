import type { Phone } from "./runtime/phone";

/** What the demo page offers to the phones in its frames. */
export interface DemoHost {
  phone(name: string): Phone | undefined;
  /** The client links to paths of the real site: "/" and "/duel/<id>". */
  navigate(name: string, path: string): void;
}

export type DemoWindow = Window & { quizDemo?: DemoHost };
