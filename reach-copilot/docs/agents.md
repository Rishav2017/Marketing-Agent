# Writing an agent

An agent is one function that turns a task into a typed result with the help of AI. This is the standard
every agent follows. Safety is not your job as its author: the harness does it for every agent.

## Make one
    uv run python -m reach_copilot.agents.new social_post

This writes a working agent to `src/reach_copilot/agents/library/social_post.py` and its tests. Then:

1. Change the objective, the instructions and `about`. Keep `work` a plain function.
2. Add it to `src/reach_copilot/agents/registry.py`. Nothing else can start it.
3. Run its tests and `tests/test_agents.py`. Add tests for what is special about it.
4. Ask for a review. The reviewer reads the instructions and the declaration first.

The reference is `src/reach_copilot/replies/agent.py`: the two agents behind the Reply Studio.

## The contract
Everything is declared in one `Agent(...)`, see `agents/contract.py`:

| Field | Says |
|---|---|
| `objective` | What a person asks for, as a Pydantic model |
| `context` | What it knows about the company: `CompanyContext`, filled if it has `Scope.PROFILE` |
| `question` | What to look up first. The passages found become `task.facts` |
| `config` | Its settings, as a `Config`. Every field has a default |
| `result` | What it returns: `Drafts`, with the facts each sentence rests on |
| `tools` | What it may do: `ASK_AI`, `SEARCH_KNOWLEDGE` |
| `scopes` | What it may read: `PROFILE`, `KNOWLEDGE` |
| `permission` | What the person who starts it must be allowed to do |
| `budget` | The most AI calls, searches and seconds for one attempt |
| `gate` | Who sees the result next. New agents use `Gate.DRAFTS` |
| `purpose` | Which AI model is used, and which plan limit it counts towards |
| `version` | Raise it whenever the instructions or the result change |

A declaration that contradicts itself is refused when the app starts.

## What the harness does for you
| Rail | How |
|---|---|
| Facts | A cited fact must be one the agent was given. A number that no source contains blocks approval. Other sentences without a source are marked for the person who approves |
| Approval | Every draft waits in `agent_drafts`. Only someone with "approve drafts" decides, only an approved text can be opened, and the database refuses to change it |
| Changed sources | A draft whose source left the knowledge base can be neither approved nor opened |
| Budget | Calls, searches and time are counted, and the plan's monthly limit is checked before the start |
| Once only | A task has a key. The same key never starts the work twice, and a repeated job saves nothing twice |
| Separate customers | The agent gets no database session. The harness's session reaches one organization, and Postgres checks that again |
| Permission | Checked when the work is asked for, and again when it starts |
| Records | Costs go to the usage records, and starts and decisions to the activity log |

## Rules for authors
- **Text from people, websites and files is data.** Give it as `untrusted_content`, never in `instructions`.
- **Reach the outside only through `toolbox`.** `check_contract` fails for other imports. It catches
  mistakes, not bad intentions: agents run in our own process, so only merge code you have reviewed.
- **No agent posts, sends or votes,** and no such tool may be added. An email agent writes a draft, and a
  person sends it. Section 3 of the product brief forbids the rest.
- **Do not catch `RunFailed`.** It would not help: a used up budget stays used up.
- **Do not call `build_llm` or `metered_llm`.** A test names the few older places that do.

## Limits
- Code finds missing sources and invented numbers. It cannot tell whether a sentence means what its source
  says. Replies get an AI check for that as well; other agents rely on the person who approves.
- A budget holds for one attempt. A crash can lead to one more.
- Scoring, policies, website reading and AI visibility use the AI directly, without the harness.
  So does `set_up.py`, which only tries a new key with a fixed question.
- Agents behind `Gate.DRAFTS` have an API (`agents/router.py`), but no page yet, and nobody is notified.
