# Quiz Battle

[![CI](https://github.com/ka1nyy/quiz-battle/actions/workflows/ci.yml/badge.svg)](https://github.com/ka1nyy/quiz-battle/actions/workflows/ci.yml)
![Cloudflare Workers + Durable Objects](https://img.shields.io/badge/Cloudflare-Workers%20%2B%20Durable%20Objects-f38020)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

Quiz Battle is a real-time quiz duel for two, on Cloudflare Workers and Durable Objects.

**[Try the demo](https://ka1nyy.github.io/quiz-battle/)**: two phones and the real duel room in one browser tab, with buttons that cut the network, close a phone, put its clock 3 hours off, or send two answers in the same millisecond. Nothing to install, and nothing leaves the page.

[![The demo: Max answers, Aigerim's phone is closed, Max sees her countdown to a forfeit and the server log shows why, then she comes back to the same question](docs/demo.gif)](https://ka1nyy.github.io/quiz-battle/)

You send a friend a link, you both get the same five questions, and the faster right answer earns more points. The server owns the clock, the answers and the score. The browser only shows what it is told, and a lost connection does not lose the duel.

_Квиз-дуэль на двоих в реальном времени: время, правильность и счёт считает сервер, а обрыв связи не ломает матч._

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ka1nyy/quiz-battle)

## Try it

You need Node.js 22.19 or newer. No account and no keys.

```bash
git clone https://github.com/ka1nyy/quiz-battle && cd quiz-battle
npm install
npm run dev
```

Open <http://localhost:8787>, create a duel, and open its link in a private window: a player is a cookie, so the second one needs a separate browser session. To play against a phone in the same network, run `npm run dev -- --ip 0.0.0.0` and open the page by the address of your computer.

Things worth trying during a duel:

- Reload the page, or close the tab and open the link again. You are back in the same round with the same time left.
- Close the private window. The other player sees "offline, loses in 20 s".
- Open your link in a second tab. It takes over, and the first one steps aside.

The demo page runs without a server: `npm run demo` serves it at <http://localhost:5173>.

![The same moment on two screens: Max has answered, and Aigerim sees only that he did](docs/duel.png)

## How a duel runs

```mermaid
stateDiagram-v2
    direction LR
    [*] --> waiting: host creates a link
    waiting --> countdown: host starts
    countdown --> question: 3 s
    question --> reveal: both answered or 20 s
    reveal --> question: 6 s
    question --> finished: after round 5
    finished --> [*]: room deleted after an hour
    note right of finished
        also reached from countdown, question and reveal
        when a player gives up or is away for 20 s
    end note
```

A right answer is worth 100 points plus up to 50 for speed. A wrong one is worth nothing.

While a question is open, this is what the browser gets. There is nothing in it to cheat with: the right option is not there, and the score of the opponent does not move until the round closes.

```json
{
  "phase": "question",
  "round": 2,
  "timeLeft": 13397,
  "you": { "name": "Max", "score": 143, "answered": true, "forfeitsIn": null },
  "opponent": {
    "name": "Aigerim",
    "score": 290,
    "answered": false,
    "forfeitsIn": null
  },
  "question": {
    "text": "Which planet has the shortest day?",
    "options": ["Saturn", "Mars", "Earth", "Jupiter"]
  },
  "yourAnswer": 3
}
```

_A real message from the duel in the picture, shortened. The full one also has the closed rounds with their answers._

## Engineering decisions

**One duel is one Durable Object.** Both players talk to the same single-threaded object, so "who was first" has one answer and needs no locks. Rooms share nothing, and the only shared table gets two rows after a duel ends. A server process with rooms in memory would be simpler, but a restart would end every duel in it.

**The rules do not know about the network.** [`duel.ts`](src/worker/duel.ts) is plain functions over plain data, and the time is an argument. That is why the tests can check the exact millisecond of a deadline. [`room.ts`](src/worker/room.ts) adds sockets, storage and alarms around it.

**No state in memory, and no `await` in the middle of a change.** Each event reads the duel from storage, changes it and writes it back synchronously. Two answers in the same millisecond cannot overwrite each other, and an evicted room continues from the same point. The runtime also holds outgoing messages until the write is durable, so a player never sees a score that could be lost.

**Every message is the whole picture.** The server sends the full view of a player after each change, not a delta. Reconnecting is then the same code as connecting. A view is about 2 KB at its largest, and there are only two players to send it to.

**A silent connection is a lost one.** A phone that enters a lift sends no close event. The browser pings every 4 seconds, the runtime answers without waking the room, and the room checks the times of those pings every 5 seconds. After 10 seconds of silence the 20-second countdown to a forfeit begins. The browser does the same check from its side and reconnects. An answer picked while offline is sent after the reconnect, and counts if the round is still open.

**Time travels as a duration.** The server sends "13,397 ms left" and not "ends at 12:00:05", so a wrong clock on the device does not matter. A late alarm never shortens a question either: the next one gets its full 20 seconds.

**The database is not needed to finish a duel.** The result is fixed in the room first. Then the room copies it to D1 and retries every 30 seconds until that works. The insert is safe to repeat, so a duel is counted exactly once.

**The cookie is the account.** It is a random value that the browser keeps. Rooms and the database see only its hash. There is no sign-up and no session table, and the price is that clearing cookies makes you a new player.

**Questions live in the repository.** [`questions/`](questions) has 206 of them in 8 topics as JSON, each with an explanation, and a link to the source where it is a fact rather than arithmetic or a line of JavaScript you can run. `npm run check:sources` opens every linked page, one a second and with no more requests after a 403 or 429, and lists the questions whose short answer or any number in the explanation is not on it. On 30 December 2026 it listed none of the 180 that have a source. A number can be found by accident ("300 kg" matched "300,508 km²"), so a clean run is a hint, not proof: longer answers, such as "Boiled meat with noodles", and the notes were also checked by reading the page. They are reviewed like code. A database with an admin panel would be more code than the game itself.

**The demo runs the production room.** The phones on the demo page are iframes with the client from `src/web`, unchanged. The room is the class from [`room.ts`](src/worker/room.ts) that Cloudflare runs. [`vite.demo.config.ts`](vite.demo.config.ts) points `cloudflare:workers` at a stand-in of a few lines, and [`demo/runtime`](demo/runtime) gives the room what Cloudflare would: storage that hands out copies, one alarm, sockets that keep an attachment and answer pings without waking the room, and events delivered one at a time. The only change the demo asked of the room was to split seating a socket out of `fetch()`. A mock of the game would have been less work, but it would show how the mock copes, not the server.

## How the demo page works

| Part       | File                                    | What it does                                                                                                                                                                                                                                                                                                                                             |
| ---------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Network    | [`network.ts`](demo/runtime/network.ts) | Each direction is a pipe with a 60 ms delay that keeps order. "Cut the network" drops everything in both pipes and tells nobody. "Drop the connection" closes both ends with code 1006. A handshake that gets no answer fails after 3 s: a browser waits longer, but the client gives up after 10 s of silence anyway, and the demo is quicker this way. |
| Runtime    | [`cloud.ts`](demo/runtime/cloud.ts)     | Storage, alarms, hibernatable sockets and the event queue for the real `DuelRoom`. "Evict the room" throws the object away and the next event builds a new one.                                                                                                                                                                                          |
| Phones     | [`phone.tsx`](demo/phone.tsx)           | Puts the in-tab socket in place of `WebSocket` and starts the real client. "Wrong clock" moves the `Date.now()` of that page, which the client never reads.                                                                                                                                                                                              |
| Server log | [`changes.ts`](demo/runtime/changes.ts) | Compares the stored duel before and after each event. An answer is logged without its option until the round closes, as the phones see it.                                                                                                                                                                                                               |
| Opponent   | [`bot.ts`](demo/bot.ts)                 | Reads at 22 characters a second, thinks for an exponentially distributed time with a mean of 1.8 s, and picks the right option 7 times in 10. It sends its commands over its own phone's socket, so a cut line stops it too.                                                                                                                             |
| Second tab | [`tabs.ts`](demo/runtime/tabs.ts)       | "Against: a friend in another tab" sends the sockets of the second tab to the first one over a `BroadcastChannel`, and the room stays in the first tab. "Open it in a second tab" opens your own phone there as the same player: the room closes the older socket with code 4000 and the first phone steps aside.                                        |

## Development

```bash
npm test        # 64 tests in the real Workers runtime with a local D1, then 17 for the demo in Node
npm run lint    # Biome and TypeScript for the worker, the client and the demo
npm run demo    # the demo page with hot reload
npm run check:sources   # needs the network, takes about 4 minutes
```

The tests open real WebSockets to real Durable Objects. They evict a room in the middle of a question, let a connection go silent, and take the database away while a result is being saved. To let 20 seconds pass, they move the times stored in the room into the past, so nothing waits.

To add a topic, put a JSON file in `questions/` and list it in [`questions.ts`](src/worker/questions.ts). Tests check its shape and that it is listed.

## Deploy your own

The button at the top copies the repository to your GitHub account, creates the Durable Object namespace and the D1 database in your Cloudflare account, and runs `npm run build` and `npm run deploy`. There are no secrets or variables to set.

From your own machine, with a Cloudflare account:

```bash
npx wrangler login
npm run deploy
```

The first deploy creates the D1 database and, when run in a terminal, writes its id into `wrangler.jsonc`. Keeping that change is optional: later deploys find the database by its name. `npm run deploy` builds the client, deploys the Worker and then applies [`migrations/`](migrations) by the binding name `DB`, which works whatever the database is called. On the very first deploy the Worker is live a few seconds before the table exists: the leaderboard fails in that window, and a duel that finishes in it saves its result 30 s later.

The demo page is published to GitHub Pages by [`pages.yml`](.github/workflows/pages.yml). In a fork, turn on Pages with "GitHub Actions" as the source.

## Limits

- The leaderboard is for fun. Nothing stops one person from playing both sides in two browsers, or from looking up an answer.
- Speed is measured when the answer reaches the server. A delay of 400 ms costs one point.
- A connection that dies without a close event is noticed after 10 to 15 seconds.
- The number of duels at the same time has not been load-tested.
- The demo shows the room's logic, not Cloudflare's timing. Its network is a 60 ms delay in the same tab, an eviction there is instant, and the runtime does not hold back messages until a write is durable, because storage in a tab is never lost.
- The demo hands the room one event at a time, even while a rematch waits for its new room. Cloudflare lets the next event in during such a wait, which is why the room reads the duel again after it, and the demo never takes that path.
- The opponent in the demo looks up the right answer in the room's storage to decide when to be wrong. The phones never see it.
- The Deploy to Cloudflare button has been checked with `wrangler deploy --dry-run` only. The rate limit binding is plain configuration and is not in the list of resources the button creates.

## Similar projects

| Project                                            | How it differs                                                                                                                                                      |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Razzia](https://github.com/Ralex91/Razzia)        | A self-hosted quiz for events: a host with a big screen, many players, your own quizzes. The better choice for a classroom. It runs on your own server with Docker. |
| [Quizmo](https://github.com/giovacalle/quizmo)     | The closest in technology: Durable Objects with alarms and hibernation. It is a full product for hosts, with e-mail login, a quiz editor and session history.       |
| [kahoot-cf](https://github.com/htlin222/kahoot-cf) | A Kahoot clone on Workers with a quiz editor and CSV import. Hosts sign in through Cloudflare Access.                                                               |

Those are one host and many players. Quiz Battle is two players and no host, so nobody has to press "next", and both the clock and a missing player are the job of the server.

## License

[MIT](LICENSE)
