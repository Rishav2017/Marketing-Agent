"""Replies in progress: one waits for approval, one is approved, and one was sent back.

People and an AI that does not exist wrote them. The steps are the app's own, so every rule about
drafts, disclosure and approval holds here too.
"""

import uuid
from dataclasses import dataclass

from reach_copilot.demo.base import Demo
from reach_copilot.demo.threads import sample_threads
from reach_copilot.demo.writing import (
    ASSIGNMENTS,
    MODEL,
    PRICING,
    add_post,
    demo_poster,
    give_fact,
    prepared_llm,
    send_no_emails,
    verify,
)
from reach_copilot.models import Role
from reach_copilot.replies.approval_models import ReplyApproval
from reach_copilot.replies.checks import EXPERIENCE_SLOT
from reach_copilot.replies.jobs import save_written
from reach_copilot.replies.models import (
    Change,
    DraftKind,
    ReplyDraft,
    ReplyProject,
    ReplyRevision,
    ThreadResearch,
)
from reach_copilot.replies.research import ResearchAnswer, UsefulFact, check_research
from reach_copilot.replies.service import (
    NewText,
    add_revision,
    assignment_for,
    get_or_add_project,
    read_desk,
    sources_still_in,
)
from reach_copilot.replies.workflow import approve, send_back, submit
from reach_copilot.replies.writing import (
    TwoDrafts,
    WrittenDraft,
    WrittenParagraph,
    WrittenSentence,
    write_two,
)
from reach_copilot.threads.models import Thread
from reach_copilot.threads.text_intake import thread_text


@dataclass(frozen=True)
class Prepared:
    """What the AI might answer for one thread."""

    post: str
    # Which source supports the sentence about the product.
    source: str
    research: ResearchAnswer
    answer: WrittenDraft
    comparison: WrittenDraft


def said(*sentences: str) -> WrittenParagraph:
    return WrittenParagraph(
        sentences=[WrittenSentence(text=text, about_us=False, facts=[]) for text in sentences]
    )


def about_us(before: str, claim: str, *after: str) -> WrittenParagraph:
    """A paragraph with one sentence about the product, which rests on the only fact."""
    ours = WrittenSentence(text=claim, about_us=True, facts=[1])
    return WrittenParagraph(sentences=[*said(before).sentences, ours, *said(*after).sentences])


def draft(*paragraphs: WrittenParagraph) -> WrittenDraft:
    return WrittenDraft(paragraphs=list(paragraphs), experience_after=len(paragraphs) - 1)


def notes(
    *,
    question: str,
    question_quote: str,
    pain_point: str,
    pain_point_quote: str,
    points_to_cover: list[str],
    why: str,
    fit: str,
    approach: str,
) -> ResearchAnswer:
    return ResearchAnswer(
        question=f"Demo notes, not from an AI. {question}",
        question_quote=question_quote,
        pain_point=pain_point,
        pain_point_quote=pain_point_quote,
        points_to_cover=points_to_cover,
        facts=[UsefulFact(number=1, why=why)],
        product_fits=True,
        product_fit_reason=fit,
        recommended_approach=approach,
    )


LABEL = "Demo text, not AI."

RIVAL_TOO_EXPENSIVE = Prepared(
    post="Demo Rival One raised its price again. There are three of us, and we only use"
    " assignments and notes. What would you switch to?",
    source=PRICING,
    research=notes(
        question="They want a cheaper tool with assignments and notes for three people.",
        question_quote="What would you switch to?",
        pain_point="They pay for features that they do not use.",
        pain_point_quote="we only use assignments and notes",
        points_to_cover=[
            "Start from the two features they need.",
            "Say how to move without losing old conversations.",
            "Say when staying is the better choice.",
        ],
        why="It states the price and that there is no free plan.",
        fit="It is made for small teams and has assignments and notes.",
        approach="Compare staying, a smaller tool and a plain mailbox. Name a drawback of each.",
    ),
    answer=draft(
        said(
            LABEL,
            "Write down the two things you really need, and try only tools that do both without"
            " an extra plan.",
        ),
        said(
            "Before you move, export your old conversations and check that you can open the file.",
            "Then forward new mail to the new place for a week while the old account still runs.",
            "That week shows what you forgot, such as signatures or automatic answers.",
        ),
        said(
            "Look at how the price grows as well, because a cheap plan for each person can cost"
            " more than a flat one once two more colleagues join.",
            "The downside of any move is that saved replies often have to be copied by hand.",
        ),
    ),
    comparison=draft(
        said(LABEL, "You can choose between a smaller plan, a smaller tool and no tool at all."),
        said(
            "Ask Demo Rival One about a smaller plan first, since staying saves you the move.",
            "That makes sense if the price is the only thing that bothers you.",
        ),
        about_us(
            "A smaller tool fits when most features stay unused.",
            "Example Desk costs $12 per person per month and has no free plan, so it is out if you"
            " want to pay nothing.",
        ),
        said(
            "Going back to a plain mailbox with labels is free.",
            "It works while everyone sits in one room, and gets messy with the first person who"
            " works elsewhere.",
        ),
    ),
)

ANSWERED_TWICE = Prepared(
    post="Two of us replied to the same customer today, twenty minutes apart, with different"
    " answers. We are four people on one mailbox. How do you avoid this without a big help desk"
    " tool?",
    source=ASSIGNMENTS,
    research=notes(
        question="They want to stop answering the same customer twice.",
        question_quote="How do you avoid this without a big help desk tool?",
        pain_point="Nobody sees that a colleague is already writing.",
        pain_point_quote="Two of us replied to the same customer today",
        points_to_cover=[
            "Give every email one owner before anyone writes.",
            "Compare a rule, a shared inbox and a help desk.",
            "Say what happens when somebody is away.",
        ],
        why="It says that others see who is writing an answer.",
        fit="It shows who is writing, which is what went wrong here.",
        approach="Start with a rule that costs nothing. Name a tool only as one option.",
    ),
    answer=draft(
        said(
            LABEL,
            "Make one person the owner of every email before anyone starts to type.",
            "A label with a name on it is enough for four people, as long as nobody touches mail"
            " that carries another name.",
        ),
        said(
            "Then agree on what happens to mail without a name.",
            "Let one person look at new mail in the morning and after lunch, and hand each message"
            " to somebody.",
            "That takes a few minutes and ends the guessing.",
        ),
        said(
            "The weak spot is holidays.",
            "Decide who takes over the open messages of someone who is away, or they will wait"
            " until that person is back.",
        ),
    ),
    comparison=draft(
        said(LABEL, "The smallest change that all four of you will stick to is the right one."),
        said(
            "Taking turns costs nothing: whoever has the day answers everything.",
            "It breaks down as soon as two questions need two different specialists.",
        ),
        about_us(
            "A shared inbox is made for this collision.",
            "Example Desk, for one, shows who is writing an answer, so nobody answers twice.",
            "The price is one more program that everyone has to keep open.",
        ),
        said(
            "A full help desk adds reports and ticket numbers.",
            "For your size that is mostly extra clicks, so look at it only when you need the"
            " numbers.",
        ),
    ),
)

ROBOT_POST = (
    "Customers say our answers sound like a robot. We use saved replies for almost everything. Are"
    " they useful, or are we just lazy?"
)
ROBOT_REPLY = (
    f"{LABEL} Saved replies are useful for facts and bad for feelings. Keep them for the steps,"
    " the addresses and the opening hours, which should read the same every time.\n\n"
    "Write the first and the last line yourself. Say back in your own words what the person asked,"
    " because that is the part that shows somebody has read it. It adds half a minute for each"
    " email, which is the real cost.\n\n"
    "Then read your ten most used texts aloud once. Whatever nobody would say on the phone can go."
    " Repeat that every few months, since old texts drift away from how your product works today."
)
ROBOT_COMMENT = "Demo comment. Please add an example of a good first line, then submit it again."


def add(demo: Demo) -> None:
    session = demo.session
    threads = sample_threads(session)
    reviewer, owner = demo.access(Role.REVIEWER), demo.access(Role.OWNER)

    submit_comparison(demo, threads[2], RIVAL_TOO_EXPENSIVE)
    approve(owner, threads[7].id, submit_comparison(demo, threads[7], ANSWERED_TWICE).id)

    # The rules of this subreddit ban text by an AI, so a person wrote this one.
    thread = threads[10]
    project = start_project(demo, thread, ROBOT_POST)
    own = ReplyDraft(id=uuid.uuid4(), project_id=project.id, kind=DraftKind.OWN)
    session.add(own)
    session.flush()
    revision = save_text_of_person(demo, project, own, ROBOT_REPLY, Change.WRITTEN)
    request = submit(reviewer, thread.id, own.id, revision.number)
    send_back(owner, thread.id, request.id, ROBOT_COMMENT)
    send_no_emails(session)


def start_project(demo: Demo, thread: Thread, post: str) -> ReplyProject:
    add_post(demo.session, thread.id, post)
    project = get_or_add_project(demo.session, thread.id)
    project.poster_id = demo_poster(demo.session, demo.access(Role.PUBLISHER).user.id).id
    demo.session.flush()
    return project


def submit_comparison(demo: Demo, thread: Thread, prepared: Prepared) -> ReplyApproval:
    """Research and both drafts, as the `prepare_reply` job saves them. A person then takes out the
    place for their own experience, and submits the draft that compares."""
    session, reviewer = demo.session, demo.access(Role.REVIEWER)
    project = start_project(demo, thread, prepared.post)
    fact = give_fact(session, project.id, prepared.source, demo.now)
    text = thread_text(session, thread.id)
    assert text is not None  # saved just now
    findings = check_research(prepared.research, text, [fact])
    session.add(
        ThreadResearch(
            project_id=project.id,
            findings=findings.model_dump(mode="json"),
            model=MODEL,
            prompt_version=0,
        )
    )
    session.flush()

    desk = read_desk(session, project)
    drafts = TwoDrafts(answer=prepared.answer, comparison=prepared.comparison)
    assignment = assignment_for(session, desk, findings)
    *both, model = write_two(prepared_llm(drafts), assignment, timeout=1)
    revisions = {}
    for kind, written in zip((DraftKind.ANSWER, DraftKind.COMPARISON), both, strict=True):
        revision_id = save_written(
            session, project, desk, kind, written, Change.DRAFTED, reviewer.user.id, model
        )
        revisions[kind] = session.get_one(ReplyRevision, revision_id)
        verify(session, revisions[kind])

    drafted = revisions[DraftKind.COMPARISON]
    edited = (drafted.text or "").replace(f"\n\n{EXPERIENCE_SLOT}", "")
    comparison = session.get_one(ReplyDraft, drafted.draft_id)
    revision = save_text_of_person(demo, project, comparison, edited, Change.EDITED, after=drafted)
    return submit(reviewer, thread.id, comparison.id, revision.number)


def save_text_of_person(
    demo: Demo,
    project: ReplyProject,
    of: ReplyDraft,
    words: str,
    change: Change,
    after: ReplyRevision | None = None,
) -> ReplyRevision:
    session = demo.session
    text = thread_text(session, project.thread_id)
    assert text is not None
    new = NewText(
        text=words,
        change=change,
        user_id=demo.access(Role.REVIEWER).user.id,
        sources=sources_still_in(after, words) if after else (),
    )
    revision = add_revision(session, of, new, after=after.number if after else 0, text=text)
    verify(session, revision)
    return revision
