# Run Reach Copilot on any computer

Works on Mac, Windows and Linux, with the AI you choose. For a server that other people use, follow
`docs/deployment.md` instead: here only this computer can open the app.

## Start

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it. It needs
   about 4 GB of memory and 10 GB of disk.
2. Get the code, with `git clone -b reach-copilot https://github.com/Rishav2017/Marketing-Agent.git` or as a ZIP file from the same branch.
3. Open a terminal in this folder, `reach-copilot/run-anywhere`, and run:

       docker compose run --rm setup
       docker compose up -d

   The setup asks which AI to use, the model and your API key, and tries them once. The first time
   takes several minutes, because it builds the app.
4. Open <http://localhost:3000>.

New here? Choose "Create an account". Emails are not sent on your own computer, so this shows the one
with the link that confirms your account:

    docker compose run --rm emails

Then connect a Reddit research tool under **Integrations**; without one, no threads are found.

## The AI

| Choice | Model, for example | Key from |
|---|---|---|
| Anthropic | press Enter for the default | <https://platform.claude.com> |
| OpenAI | the name of a GPT model | <https://platform.openai.com> |
| Gemini | the name of a Gemini model | <https://aistudio.google.com> |
| OpenRouter | `company/model`, as its site writes it | <https://openrouter.ai> |
| Another service | as the service writes it | any API in the form of OpenAI's chat completions |

- The model must support **structured outputs** (JSON schema). Better models write better replies.
- To change the AI or key, run the setup again, then `docker compose up -d`.
- You pay the service for its use. `settings.env` limits it for each company: 100 threads scored and
  5 drafted automatically a day. Lower `REACH_SCORING_DAILY_LIMIT` and
  `REACH_AUTOMATIC_DRAFTS_PER_DAY` to spend less. The usage page knows the prices of Claude models
  only and lists others as "unknown cost".
- A model on this same computer, such as with Ollama: choose 5 and use
  `http://host.docker.internal:11434/v1`. Small models often write poor replies.
- `REACH_EMBEDDING_PROVIDER=voyage` with `REACH_VOYAGE_API_KEY` makes finding facts in a large
  knowledge base better. Without it the search is only a rough stand-in.

## Every day

    docker compose up -d       # start, also after an update of the code with: up -d --build
    docker compose down        # stop; everything stays saved
    docker compose logs -f     # what it is doing

It starts by itself with Docker. It searches once a day, about 05:00 UTC, while the computer is awake.
If port 3000 is taken, put `REACH_PORT=3100` into a file `.env` in this folder.

## Move everything to another computer

On the old computer, in this folder:

    docker compose run --rm save

Copy `moving/reach.dump` and `settings.env` to the same places in this folder on the new computer,
over a USB stick or something else private: they hold your data and keys. There:

    docker compose down
    docker compose run --rm load
    docker compose up -d

Stop the app on the old computer. Two copies that use the same research tool sign each other out.
What was on the new computer before is kept in a database called `reach_before_DATE`.
