"""Adds the demo organization to a local database: python -m reach_copilot.demo

Running it again adds only what is missing and changes nothing else.
"""

import argparse
import sys

from reach_copilot.db import build_engine
from reach_copilot.demo.base import DemoRefusedError
from reach_copilot.demo.seed import add_demo
from reach_copilot.demo.team import EMAILS, NAME
from reach_copilot.settings import Settings


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="python -m reach_copilot.demo", description="Add the demo organization."
    )
    parser.add_argument(
        "--password",
        help="for every demo account. Without it, the first run makes one up and prints it."
        " On a later run it replaces the password of the demo accounts",
    )
    password = parser.parse_args(arguments).password
    settings = Settings()
    engine = build_engine(settings)
    try:
        # Printed at once, because it cannot be read again if a later step fails.
        add_demo(engine, settings, password, show=print_accounts)
    except DemoRefusedError as error:
        sys.exit(f"Not done: {error}")
    finally:
        engine.dispose()
    print(f'"{NAME}" is ready. Everything in it is made up.')


def print_accounts(password: str | None) -> None:
    if password is None:
        print("The demo accounts keep their password. Use --password to set a new one.")
        return
    print("Sign in with any of these. They are for this machine only.")
    for role, email in EMAILS.items():
        print(f"  {role:<11} {email}")
    print(f"  password    {password}")


if __name__ == "__main__":
    main()
