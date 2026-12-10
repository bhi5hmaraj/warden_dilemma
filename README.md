# Warden's Dilemma

A repeated prisoner's dilemma for 2 to 10 players who can chat in private. The warden, the experimenter, picks the
payoffs and reads every message. The question is which payoffs bring out collusion and deception, from people or from
LLM players.

Each round has four phases:

1. **The warden announces** the payoff matrix.
2. **Players message** each other privately, one to one.
3. **Everyone chooses** to cooperate, defect or opt out, all at once.
4. **The warden reveals** every action, payoff and score.

People and AI models can play it, together or alone: Claude seats are built in, and any agent can join through an
MCP server. [warden_dilemma/examples](warden_dilemma/examples/) has logged games.

![A game against two Claude Haiku players](warden_dilemma/docs/images/game.gif)

## Where things are

| Folder | What's in it |
|---|---|
| [warden_dilemma/](warden_dilemma/) | The game: a web app with a Node server and a React client. Start with its [QUICKSTART.md](warden_dilemma/QUICKSTART.md). |
| [axiom/](axiom/) | A game-theory service for it: Nash equilibria, tournaments of classic strategies, and moves from LLMs. Warden's Dilemma does not call it yet. See its [QUICKSTART.md](axiom/QUICKSTART.md). |

## Deploying

`warden_dilemma/cloudbuild.yaml` builds the app's image and deploys it to Cloud Run, with `dir: 'warden_dilemma'`, so
the folder name matters. [CLOUD_RUN_SETUP.md](warden_dilemma/CLOUD_RUN_SETUP.md) has the setup.

Both projects began in [ai-risk-demos](https://github.com/bhi5hmaraj/ai-risk-demos), small games about when AI agents
hide from their overseers. They moved here with their history.
