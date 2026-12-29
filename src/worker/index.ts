import { CLOSE, cleanName, type HomeData } from "../protocol";
import { isTopic, topicList } from "./questions";
import { leaderboard } from "./results";
import { refuseSocket } from "./room";

export { DuelRoom } from "./room";

const YEAR = 365 * 24 * 60 * 60;

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname, origin } = new URL(request.url);
    const route = `${request.method} ${pathname}`;
    const socketPath = pathname.match(/^\/api\/duels\/([0-9a-f]{64})\/socket$/);

    // Browsers send the cookie with a WebSocket opened by any site, so check who is asking.
    if ((request.method === "POST" || socketPath) && request.headers.get("Origin") !== origin) {
      return new Response("wrong origin", { status: 403 });
    }

    if (route === "POST /api/session") return openSession(request);
    if (route === "GET /api/home") {
      const home: HomeData = { topics: topicList(), leaders: await leaderboard(env.DB) };
      return Response.json(home);
    }

    const playerId = await identify(request);
    if (route === "POST /api/duels") {
      if (!playerId) return new Response("no session", { status: 401 });
      return createDuel(request, env, playerId);
    }
    if (socketPath) {
      if (!playerId) return new Response("no session", { status: 401 });
      return openSocket(request, env, socketPath[1] as string, playerId);
    }
    return new Response("not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

/** The random cookie is the whole account. There is nothing to store and nothing to sign. */
function openSession(request: Request): Response {
  if (readToken(request)) return new Response(null, { status: 204 });
  const token = crypto.randomUUID();
  const secure = request.url.startsWith("https:") ? "; Secure" : "";
  return new Response(null, {
    status: 204,
    headers: {
      "Set-Cookie": `player=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${YEAR}${secure}`,
    },
  });
}

const readToken = (request: Request) =>
  request.headers.get("Cookie")?.match(/(?:^|; )player=([0-9a-f-]{36})(?:;|$)/)?.[1];

/** Rooms and the database see only a hash, so a leaked id cannot be used to play as someone. */
async function identify(request: Request): Promise<string | null> {
  const token = readToken(request);
  if (!token) return null;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return new Uint8Array(hash).toHex();
}

async function createDuel(request: Request, env: Env, playerId: string): Promise<Response> {
  const { success } = await env.CREATE_LIMIT.limit({
    key: request.headers.get("CF-Connecting-IP") ?? "local",
  });
  if (!success) return new Response("too many duels, wait a minute", { status: 429 });

  const body = await request.json<{ topic?: unknown; name?: unknown } | null>().catch(() => null);
  const name = cleanName(body?.name);
  const topic = body?.topic;
  if (!name || !isTopic(topic)) return new Response("bad name or topic", { status: 400 });

  const id = env.DUELS.newUniqueId();
  await env.DUELS.get(id).create(topic, { id: playerId, name });
  return Response.json({ id: id.toString() }, { status: 201 });
}

function openSocket(
  request: Request,
  env: Env,
  duelId: string,
  playerId: string,
): Response | Promise<Response> {
  if (request.headers.get("Upgrade") !== "websocket") {
    return new Response("expected a WebSocket", { status: 426 });
  }
  let id: DurableObjectId;
  try {
    id = env.DUELS.idFromString(duelId);
  } catch {
    // Real ids are signed, so a made-up one is refused here and wakes no room.
    return refuseSocket(CLOSE.gone);
  }
  const headers = new Headers(request.headers);
  headers.set("X-Player-Id", playerId);
  return env.DUELS.get(id).fetch(new Request(request, { headers }));
}
