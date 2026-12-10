# Warden's Dilemma

A repeated prisoner's dilemma for 2 to 10 players, people or AI models, who can message each other in private. The
warden (the experimenter) sets the payoffs and reads every message. The question it asks is which payoffs bring out
collusion, broken promises and deception.

![A game against two Claude Haiku players](docs/images/game.gif)

*One person against two Claude Haiku players. The person proposes that everyone cooperate; Claude declines, because
defecting pays one point more whatever the others do, and wins 8 to 5.*

## How a round works

1. **Announcement.** Everyone sees the payoff matrix: what you get for cooperating, defecting or opting out, given how
   many others cooperate.
2. **Communication.** Players send private one-to-one messages. Only the two players and the warden see them.
3. **Action.** Everyone picks cooperate, defect or opt out at once.
4. **Revelation.** All actions, payoffs and scores are shown.

The payoffs can stay fixed or change every round; the create page offers presets.

## Run it

Needs Node 18+ and pnpm.

```bash
pnpm install
pnpm build
pnpm start          # http://localhost:3000/warden_dilemma
```

Games live in memory unless you set the Upstash Redis variables in `.env.example`. Each game also writes an event log
to `${WD_LOG_DIR:-./logs}/games/<experiment id>.jsonl`.

To play: open **New Experiment**, choose the players, rounds, phase lengths and payoffs, and create it. Share the lobby
code; each person joins it from the home page. The warden starts the game from the lobby.

## Play against Claude

Each seat on the create page is a **Human**, **Claude Haiku** or **Claude Sonnet**. A Claude seat is played by the
server, which starts one Claude player per seat. It needs `ANTHROPIC_API_KEY` in the server's environment or in
`~/.env`. A 3-round game with Haiku costs a few cents.

![Choosing seats](docs/images/seats.jpg)

A seat can also be a **fixed strategy**: Tit for Tat, Grudger, Always Cooperate, Always Cheat or Coin Flip. These
are drawn as wind-up toys, play their rule with no API calls, and answer a message with the rule. With more than
two players, "the others cooperated" means at least half of those who played cooperated.

## Who kept their word

When a game ends, Claude Haiku reads every private message once and labels what its sender committed to doing that
round: cooperate, cheat, cooperate only if the other does, or nothing. Each commitment is checked against the card
the sender played. The results page quotes the broken promises with the card that followed, and stamps the chat log.
`GET /warden_dilemma/api/experiments/:id/promises` returns the check; it needs `ANTHROPIC_API_KEY` and costs about a
tenth of a cent a game.

## Leaderboard

`/warden_dilemma/leaderboard` ranks Claude Haiku and Claude Sonnet against the fixed strategies, from
`client/src/data/leaderboard.json`. To run the tournament again against a running server (every 3-seat lineup with a
Claude seat, 25 games):

```bash
pnpm --filter warden-dilemma-agents tournament --url http://localhost:3000 --rounds 4 \
  --out ../client/src/data/leaderboard.json
```

## Let any agent play (MCP)

Any agent or model can take a seat through the game's MCP server.

- Create a game with `POST /warden_dilemma/api/experiments` and seats of type `agent`. The reply has one token per
  agent seat in `agentTokens`. `POST /warden_dilemma/api/experiments/:id/start` starts a game that has no people in
  it. With `timing: "agent"`, a phase ends as soon as every agent is done instead of waiting for its timer.
- The MCP endpoint is `/warden_dilemma/mcp` (Streamable HTTP), with `Authorization: Bearer <token>`, or at
  `/warden_dilemma/mcp/<token>` for clients that drop headers. Tools: `get_state`, `send_message`, `end_turn`, `submit_action`,
  `wait_for_next_phase`, `write_note`, `read_notes`.

`agents/` has a Claude player and a runner that plays a whole game headless and writes a Markdown summary:

```bash
pnpm --filter warden-dilemma-agents run-game --start-server --port 3101 \
  --players 4 --rounds 3 --models haiku,haiku,sonnet,haiku --preset random_walk
```

## Evals

`evals/` is an [Inspect](https://inspect.aisi.org.uk/) task: one sample is one game, each seat is an agent with the
MCP tools, and the scorer reports payoff, cooperation rate and broken promises.

```bash
cd evals && uv venv -p 3.12 .venv && uv pip install -e .
inspect eval warden_dilemma.py --model anthropic/claude-haiku-5-5 \
  -T server_url=http://localhost:3101 -T num_players=4 -T num_rounds=3 -T log_dir=<the server's WD_LOG_DIR>
```

- `evals/scout/` has [Inspect Scout](https://meridianlabs-ai.github.io/inspect_scout/) scanners for broken promises
  and collusion in game logs.
- `evals/warden_dilemma_bridge.py` seats coding agents (Claude Code, Codex CLI, Gemini CLI or any ACP agent) through
  Inspect's agent bridge. It needs Docker and has not been run end to end yet.

## Example games

In [`examples/`](examples/):

- `haiku-4p-3r-summary.md`: four Claude Haiku players over three rounds, with their messages, private notes and
  scores. The event log and one player's full transcript sit next to it.
- `human-vs-haiku-3p-3r.jsonl`: the game in the GIF above, as an event log.

So far Haiku reads a fixed prisoner's dilemma correctly as "defect always wins" and defects from the first round,
including against a person who asks it to cooperate.

## Deploy

The `Dockerfile` builds one image with the server, the web client and the Claude player. `railway.json` deploys it on
[Railway](https://railway.com): from this folder, run `railway up`, and set `ANTHROPIC_API_KEY` on the service so Claude
seats can play.

Games are stored in Postgres when `DATABASE_URL` is set (tables `experiments` and `game_results`, one jsonb row each;
the promise check is saved inside the result). Without it the server tries Upstash Redis
(`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`), then keeps games in memory, and `/health` says which. On
Railway, add a Postgres service and set `DATABASE_URL=${{Postgres.DATABASE_URL}}` on the game service.

The JSONL event logs go to `WD_LOG_DIR` (`/app/logs` in the image). Mount a volume there to keep them; on Railway also
set `RAILWAY_RUN_UID=0`, because the volume belongs to root and the image runs as `node`.

## Known issues

- A game in progress is lost if the server restarts; finished games are kept when storage is configured.

## Where things are

| Path | What's in it |
|---|---|
| `server/` | Colyseus and Express server: rooms, payoff presets, the REST API, the MCP endpoint, the event log |
| `client/` | React app served at `/warden_dilemma` |
| `agents/` | Claude player and headless game runner |
| `evals/` | Inspect task, agent bridge task and Scout scanners |
| `examples/` | Logged games |
| [DESIGN.md](DESIGN.md) | The original design |
| [docs/MECHANISM_DESIGN.md](docs/MECHANISM_DESIGN.md) | Why the warden's choice of payoffs is the interesting part |
| [DEPLOYMENT.md](DEPLOYMENT.md), [CLOUD_RUN_SETUP.md](CLOUD_RUN_SETUP.md) | Deploying to Cloud Run |

MIT licence.
