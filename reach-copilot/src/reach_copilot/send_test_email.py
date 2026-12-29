"""Sends one email to check the settings: python -m reach_copilot.send_test_email you@example.com"""

import argparse
import sys

from reach_copilot.email import EmailMessage, EmailNotSent, SmtpEmailSender, build_email_sender
from reach_copilot.settings import Settings


def main(arguments: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Send one test email with the current settings.")
    parser.add_argument("to", help="your own email address")
    to = parser.parse_args(arguments).to
    sender = build_email_sender(Settings())
    if not isinstance(sender, SmtpEmailSender):
        sys.exit("Email is not set up. Set REACH_SMTP_HOST and the settings that go with it.")
    try:
        sender.send(
            EmailMessage(
                to=to,
                subject="Test email from Reach Copilot",
                body="This is a test. Sending email from Reach Copilot works.",
            )
        )
    except EmailNotSent as error:
        sys.exit(f"Not sent: {error.reason}")
    print("The email service accepted the message. Check the inbox, and the spam folder.")


if __name__ == "__main__":
    main()
