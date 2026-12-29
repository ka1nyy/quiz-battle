import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Duel } from "./Duel";
import { Home } from "./Home";
import "./styles.css";

const duelId = location.pathname.match(/^\/duel\/([0-9a-f]{64})$/)?.[1];
const page = duelId ? <Duel id={duelId} /> : <Home />;

// The cookie from this request is what a duel later recognises the player by.
const session = await fetch("/api/session", { method: "POST" }).catch(() => null);

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    {session?.ok ? page : <p className="card">No connection to the server. Reload the page.</p>}
  </StrictMode>,
);
