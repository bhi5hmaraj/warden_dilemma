# Axiom

A small game-theory service for Warden's Dilemma. It computes Nash equilibria, runs tournaments between the 240
classic strategies in the [Axelrod](https://github.com/Axelrod-Python/Axelrod) library, and asks an LLM for a move.
Warden's Dilemma does not call it yet.

## Run it

Needs Python 3.11 or 3.12.

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8000      # docs at http://localhost:8000/docs
pytest                                # 7 tests
```

Or with Docker: `docker build -t axiom . && docker run -p 8000:8000 axiom`.

## Try it

A prisoner's dilemma from the row player's side. Axiom treats the game as symmetric, so the column player's payoffs
are the transpose:

```bash
curl -X POST localhost:8000/equilibrium -H 'content-type: application/json' \
  -d '{"matrix": [[3, 0], [5, 1]]}'
# {"equilibria":[{"player1_strategy":[0.0,1.0],"player2_strategy":[0.0,1.0]}],"is_unique":true,
#  "pure_equilibria":[{"row":1,"col":1}]}        ← both defect

curl -X POST localhost:8000/tournament -H 'content-type: application/json' \
  -d '{"strategies": ["TitForTat", "Defector", "Cooperator"], "turns": 20, "repetitions": 2}'
# Defector wins, Tit For Tat second, Cooperator last
```

## Endpoints

| Endpoint | What it does |
|---|---|
| `GET /health` | Status and library versions |
| `POST /equilibrium` | Nash equilibria, mixed and pure, of a symmetric 2-player game |
| `GET /strategies` | The Axelrod strategies, with their classifiers |
| `POST /strategies/analyze` | A strategy's cooperation pattern against others |
| `POST /strategies/{name}/play` | The next move of one strategy, given a history of `{round, my_action, opponent_action}` |
| `POST /tournament` | A round-robin tournament: rankings, scores, cooperation rates |
| `GET /llm/models`, `POST /llm/play` | A move from an OpenAI or Anthropic model, given the history |
| `/policies` | Saved prompts and settings for LLM players |
| `/experiments` | Saved batches of LLM-vs-strategy games, run in the background |

The LLM endpoints read `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. Policies and experiments are kept in memory, or in
Redis when `REDIS_URL` is set. [docs/](docs/) has the design notes.

MIT licence.
