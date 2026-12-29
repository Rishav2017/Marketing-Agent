"""What Reddit's subreddits may hold against a publisher's account.

The age and karma are what the person typed in. We cannot check them.
"""

from datetime import datetime, timedelta

from reach_copilot.platforms.base import AccountWarning, WarningCode
from reach_copilot.policies.meaning import MinimumCheck, PublisherAccount, check_account
from reach_copilot.policies.policy import ConfirmedPolicy, MinimumStatus

# From section 16 of the product brief.
MIN_AGE_DAYS = 30
MIN_KARMA = 150
# Our own choice.
NUMBERS_GO_STALE_AFTER = timedelta(days=30)


def about_account(account: PublisherAccount | None, now: datetime) -> list[AccountWarning]:
    found = []
    if account is None or account.age_days is None or account.karma is None:
        message = (
            "Enter your Reddit account's age and karma in your posting identity, so that we can "
            "compare them with what subreddits ask for."
        )
        found.append(AccountWarning(WarningCode.ACCOUNT_NOT_ENTERED, message))
    if account is None:
        return found
    if now.date() - account.entered_on > NUMBERS_GO_STALE_AFTER:
        message = (
            f"You entered your account's numbers on {account.entered_on:%B} "
            f"{account.entered_on.day}, {account.entered_on.year}. Look them up again."
        )
        found.append(AccountWarning(WarningCode.ACCOUNT_OUTDATED, message))
    age = account.age_on(now.date())
    if age is not None and age < MIN_AGE_DAYS:
        message = (
            f"Your account is {days(age)} old. Under {MIN_AGE_DAYS} days, some subreddits remove "
            "replies."
        )
        found.append(AccountWarning(WarningCode.ACCOUNT_TOO_NEW, message))
    if account.karma is not None and account.karma < MIN_KARMA:
        message = (
            f"Your account has {account.karma} karma. Under {MIN_KARMA}, some subreddits remove "
            "replies."
        )
        found.append(AccountWarning(WarningCode.LOW_KARMA, message))
    return found


def about_minimums(
    account: PublisherAccount | None, confirmed: ConfirmedPolicy | None, now: datetime
) -> list[AccountWarning]:
    if confirmed is None:
        return []
    found = []
    age, karma = confirmed.policy.min_account_age_days, confirmed.policy.min_karma
    if MinimumStatus.UNCLEAR in (age.status, karma.status):
        message = (
            "The subreddit asks for a minimum account age or karma, but its rules do not say "
            "clearly how much. Read them before you post."
        )
        found.append(AccountWarning(WarningCode.COMMUNITY_MINIMUM_UNCLEAR, message))
    if account is None:
        return found
    check = check_account(confirmed, account, today=now.date())
    if check.account_age is MinimumCheck.NOT_MET and age.value is not None:
        message = f"The subreddit asks for accounts that are at least {days(age.value)} old."
        found.append(AccountWarning(WarningCode.BELOW_COMMUNITY_AGE, message))
    if check.karma is MinimumCheck.NOT_MET:
        message = f"The subreddit asks for at least {karma.value} karma."
        found.append(AccountWarning(WarningCode.BELOW_COMMUNITY_KARMA, message))
    return found


def days(number: int) -> str:
    return "1 day" if number == 1 else f"{number} days"
