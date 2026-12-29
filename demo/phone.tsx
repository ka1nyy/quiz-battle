/**
 * The real client in one phone of the demo. Inside the demo page it gets the in-tab network in
 * place of WebSocket. Opened in a tab of its own, it is the second player, and its sockets go to
 * the demo tab over a BroadcastChannel.
 */
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Duel } from "../src/web/Duel";
import "../src/web/styles.css";
import "./phone.css";
import type { DemoWindow } from "./host";
import { channelSocketClass } from "./runtime/tabs";

const duelId = new URLSearchParams(location.search).get("duel") ?? "";
const host = window.parent === window ? undefined : (window.parent as DemoWindow).quizDemo;
const phone = host?.phone(window.name);

/** The client links to paths of the real site: "/" and "/duel/<id>". */
function navigate(path: string): void {
  const id = path.match(/^\/duel\/([0-9a-f]{64})$/)?.[1];
  if (host) host.navigate(window.name, path);
  else location.assign(id ? `phone.html?duel=${id}` : "./");
}

/**
 * Like the cookie of the real site: one player per tab, kept across reloads. With `as`, the tab
 * is a player of the demo page opened a second time.
 */
function playerOfThisTab(): string {
  const id =
    new URLSearchParams(location.search).get("as") ??
    sessionStorage.getItem("player") ??
    crypto.randomUUID();
  sessionStorage.setItem("player", id);
  return id;
}

if (phone) {
  Object.assign(window, { WebSocket: phone.socketClass() });
} else {
  const Socket = channelSocketClass(playerOfThisTab(), "the other tab");
  Object.assign(window, { WebSocket: Socket });
  addEventListener("pagehide", () => Socket.closeAll());
}

document.addEventListener("click", (event) => {
  const link = (event.target as Element).closest("a[href^='/']");
  if (!link) return;
  event.preventDefault();
  navigate(link.getAttribute("href") ?? "/");
});

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    {!phone && (
      <p className="tab-note">
        The second phone of the <a href="./">Quiz Battle demo</a>. The duel runs in the demo tab, so
        keep that one open.
      </p>
    )}
    <Duel id={duelId} />
  </StrictMode>,
);
