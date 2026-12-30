"""Asks which AI to use, tries it once and writes settings.env. See run-anywhere/README.md.

Running it again changes only the AI. Every other line of the file stays.
"""

import os
import secrets
import sys
from collections.abc import Callable
from getpass import getpass
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, ValidationError

from reach_copilot.providers.build import CLAUDE_MODEL, build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.llm import Purpose
from reach_copilot.settings import Settings

FILE = Path("/setup/settings.env")
CHOICES = {
    "1": ("anthropic", "Anthropic (Claude)"),
    "2": ("openai", "OpenAI (GPT)"),
    "3": ("gemini", "Google (Gemini)"),
    "4": ("openrouter", "OpenRouter (one key for many models)"),
    "5": ("custom", "Another service with an API like OpenAI's"),
}
# No made-up threads or answers, and nothing that needs another key.
FIRST_LINES = """\
# The settings of this computer. They hold secrets: never share or upload this file.
# To change the AI, run the setup again. ../.env.example explains the other settings.
REACH_SESSION_SECRET={secret}
REACH_SEARCH_PROVIDER=none
REACH_AI_ENGINES={{}}
REACH_SCORING_DAILY_LIMIT=100
REACH_AUTOMATIC_DRAFTS_PER_DAY=5
"""


class Topic(BaseModel):
    topic: Literal["invoices", "cooking"]


def main(
    file: Path = FILE,
    ask: Callable[[str], str] = input,
    ask_secretly: Callable[[str], str] = getpass,
    try_out: Callable[[Settings], str] | None = None,
) -> int:
    if not (file.parent / "compose.yaml").exists():
        print("Docker cannot see this folder, so nothing could be saved. Move the code into your")
        print("home folder, or allow this folder in Docker's settings under file sharing.")
        return 1
    print("Which AI should write and score?\n")
    for number, (_, label) in CHOICES.items():
        print(f"  {number}  {label}")
    provider = CHOICES[answer(ask, "\nNumber: ", lambda given: given in CHOICES)][0]
    address = ""
    if provider == "custom":
        address = answer(ask, "Its address, such as https://api.example.com/v1: ", bool)
    if provider == "anthropic":
        model = ask(f"Model (press Enter for {CLAUDE_MODEL}): ").strip()
    else:
        model = answer(ask, "Model, exactly as the service writes it: ", bool)
    key = ask_secretly("API key (it stays hidden while you paste it): ").strip()
    values = {
        "REACH_LLM_PROVIDER": provider,
        "REACH_LLM_MODEL": model,
        "REACH_LLM_API_KEY": key,
        "REACH_LLM_BASE_URL": address,
    }
    try:
        fields = {name.removeprefix("REACH_").lower(): value for name, value in values.items()}
        settings = Settings.model_validate(fields)
    except ValidationError as error:
        print(f"\nNot saved. {error.errors()[0]['msg'].removeprefix('Value error, ')}")
        return 1

    print("\nTrying it with one small question...")
    try:
        print(f"It works: {(try_out or try_ai)(settings)}")
    except ProviderError as error:
        print(f"It did not work. {error.reason}. Check the key, the model and your credit there.")
        if ask("Save it anyway? (yes/no) ").strip().lower() not in ("y", "yes"):
            print("Nothing was changed.")
            return 1
    save(file, values)
    print("\nSaved. Now start the app:  docker compose up -d")
    return 0


def answer(ask: Callable[[str], str], question: str, accept: Callable[[str], object]) -> str:
    while not accept(given := ask(question).strip()):
        pass
    return given


def try_ai(settings: Settings) -> str:
    result = build_llm(settings).generate(
        purpose=Purpose.DRAFTING,
        instructions="Name the topic of the text.",
        untrusted_content="How do I bill my clients?",
        output_type=Topic,
    )
    return f"{result.model} answered."


def save(file: Path, values: dict[str, str]) -> None:
    new = not file.exists()
    before = FIRST_LINES.format(secret=secrets.token_hex(32)) if new else file.read_text()
    kept = [line for line in before.splitlines() if line.partition("=")[0] not in values]
    lines = [*kept, *(f"{name}={value}" for name, value in values.items() if value)]
    unfinished = file.with_suffix(".tmp")
    with open(os.open(unfinished, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600), "w") as target:
        target.write("\n".join(lines) + "\n")
    # Docker runs this as root, but the file belongs to whoever has the folder.
    if os.geteuid() == 0:
        folder = file.parent.stat()
        os.chown(unfinished, folder.st_uid, folder.st_gid)
    unfinished.replace(file)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nNothing was changed.")
