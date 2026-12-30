"""The background jobs of the Reply Studio.

Their arguments are only ids and choices: text from the thread or a person never goes into the
queue. Each step saves its result, so research stays even if the drafts then fail.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session

from reach_copilot.agents.contract import Fact
from reach_copilot.agents.harness import find_knowledge, perform, service_failed
from reach_copilot.jobs.job import tracked_job
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.runs import Run, RunFailed
from reach_copilot.notifications.kinds import DraftsReady, Kind
from reach_copilot.notifications.notify import notify
from reach_copilot.organizations.permissions import Permission
from reach_copilot.providers.build import build_llm
from reach_copilot.providers.calls import ProviderError
from reach_copilot.providers.services import Service
from reach_copilot.replies.agent import (
    REPLY_WRITER,
    THREAD_RESEARCHER,
    ReplyBrief,
    ResearchContext,
    ResearchThread,
    RewriteOrder,
    WriteReply,
    given,
)
from reach_copilot.replies.approvals import BEING_POSTED, current_request, is_being_posted
from reach_copilot.replies.models import (
    Change,
    DraftKind,
    ReplyDraft,
    ReplyPassage,
    ReplyProject,
    ThreadResearch,
)
from reach_copilot.replies.research import (
    RESEARCH_PROMPT_VERSION,
    Findings,
)
from reach_copilot.replies.service import (
    Desk,
    NewText,
    add_revision,
    assignment_for,
    drafts_of,
    find_findings,
    find_research,
    newest_numbers,
    newest_revision,
    newest_revisions,
    read_desk,
    require_same_text,
    verify_revision,
    what_is_missing,
)
from reach_copilot.replies.writing import (
    CHANGES,
    DRAFTING_PROMPT_VERSION,
    Rewrite,
    Tone,
    Written,
    take_apart,
)
from reach_copilot.settings import Settings
from reach_copilot.usage.metered import metered_llm

# Research, two attempts at writing and two verifications, with some room.
PREPARE_SECONDS = 10 * 60


def draft_changed() -> RunFailed:
    return RunFailed(
        "draft_changed", "Someone changed the draft meanwhile, so nothing was replaced. Try again."
    )


@tracked_job(max_retries=2, time_limit_seconds=PREPARE_SECONDS)
def prepare_reply(session: Session, run: Run, project_id: str) -> None:
    """Research the thread, then write two drafts if the policy allows it."""
    user_id = session.get_one(JobRun, run.id).started_by
    research_and_write(session, run, project_id, asked_by=user_id)


@tracked_job(max_retries=2, time_limit_seconds=PREPARE_SECONDS)
def prepare_reply_unasked(session: Session, run: Run, project_id: str) -> None:
    """The same for automatic.py. Its starter is responsible for it, but did not ask for it."""
    research_and_write(session, run, project_id, asked_by=None)


# While one of these works, nothing else may write for the thread.
WRITING_JOBS = ("prepare_reply", "prepare_reply_unasked", "rewrite_draft")


def research_and_write(
    session: Session, run: Run, project_id: str, *, asked_by: uuid.UUID | None
) -> None:
    project = session.get(ReplyProject, uuid.UUID(project_id))
    if project is None:
        raise RunFailed("not_found", "This reply no longer exists.")
    run.result_id = project.id
    numbers = newest_numbers(session, project.id)

    findings = do_research(session, run, project)
    desk = read_desk(session, project)
    if what_is_missing(desk):
        return  # The page says why there are no drafts.
    brief = ReplyBrief(assignment=assignment_for(session, desk, findings))
    run.report("writing_drafts")
    result = perform(
        session, run, REPLY_WRITER, objective=WriteReply(), context=brief, facts=given(desk.facts)
    ).value
    answer, comparison = result.written

    require_same_text(session, desk)
    require_same_rules(session, project, desk)
    if newest_numbers(session, project.id) != numbers:
        raise draft_changed()
    revisions = [
        save_written(session, project, desk, kind, written, Change.DRAFTED, asked_by, result.model)
        for kind, written in ((DraftKind.ANSWER, answer), (DraftKind.COMPARISON, comparison))
    ]
    llm = metered_llm(session, build_llm(Settings()))
    for done, revision_id in enumerate(revisions):
        run.report("verifying", done, len(revisions))  # also stops an attempt that is over
        session.commit()
        verify_revision(session, llm, revision_id)
    run.report("verifying", len(revisions), len(revisions))
    # Saved together with the run's success, so a finished run tells its person exactly once.
    # Nobody asked for automatic drafts, so everyone who can work on them hears of those.
    notify(
        session,
        Kind.DRAFTS_READY,
        {asked_by} if asked_by else Permission.EDIT_DRAFTS,
        DraftsReady(thread_id=desk.thread_id, community=desk.community),
        dedupe_key=str(run.id),
    )


def do_research(session: Session, run: Run, project: ReplyProject) -> Findings:
    desk = read_desk(session, project)
    stopped = next((item for item in what_is_missing(desk) if item.stops_research), None)
    if stopped or desk.text is None:
        message = stopped.message if stopped else "Add the text of the post first."
        raise RunFailed("something_missing", message)
    session.commit()

    run.report("reading_knowledge")
    try:
        found = find_knowledge(session, f"{desk.title}\n{desk.text.post}")
    except ProviderError as error:
        raise service_failed(session, error, Service.EMBEDDINGS) from None
    saved = {
        passage.chunk_id: passage
        for passage in session.scalars(
            select(ReplyPassage).where(ReplyPassage.project_id == project.id)
        )
    }
    given_at = datetime.now(UTC)
    facts = []
    for passage in found:
        row = saved.get(passage.chunk_id)
        if row is None:
            row = ReplyPassage(
                id=uuid.uuid4(),
                project_id=project.id,
                source_id=passage.source_id,
                chunk_id=passage.chunk_id,
                heading=passage.heading,
                page=passage.page,
                text=passage.text,
            )
            session.add(row)
        row.given_at = given_at
        facts.append(Fact(id=row.id, text=row.text))
    session.commit()

    run.report("researching")
    result = perform(
        session,
        run,
        THREAD_RESEARCHER,
        objective=ResearchThread(title=desk.title, text=desk.text),
        context=ResearchContext(product=desk.product, conditions=desk.conditions),
        facts=facts,
    ).value
    findings = result.findings

    require_same_text(session, desk)
    research = find_research(session, project.id)
    if research is None:
        research = ThreadResearch(project_id=project.id)
        session.add(research)
    research.findings = findings.model_dump(mode="json")
    research.model = result.model
    research.prompt_version = RESEARCH_PROMPT_VERSION
    session.flush()
    run.report("research_done")
    session.commit()
    return findings


def require_same_rules(session: Session, project: ReplyProject, desk: Desk) -> None:
    """A policy that got stricter while the AI was writing must win."""
    session.refresh(project)
    now = read_desk(session, project)
    if (now.terms, now.identity) != (desk.terms, desk.identity):
        raise RunFailed(
            "rules_changed", "The policy or the person posting changed meanwhile. Start again."
        )


def save_written(
    session: Session,
    project: ReplyProject,
    desk: Desk,
    kind: DraftKind,
    written: Written,
    change: Change,
    user_id: uuid.UUID | None,
    model: str,
) -> uuid.UUID:
    if desk.text is None:
        raise ValueError("Drafts need the thread's text")
    draft = drafts_of(session, project.id).get(kind)
    current = current_request(session, project.id)
    if draft and current and current.draft_id == draft.id and is_being_posted(current):
        raise RunFailed("being_posted", BEING_POSTED)  # opened while the AI was writing
    if draft is None:
        draft = ReplyDraft(id=uuid.uuid4(), project_id=project.id, kind=kind)
        session.add(draft)
        session.flush()
    new = NewText(
        text=written.text,
        change=change,
        user_id=user_id,
        sources=written.sources,
        problems=written.problems,
        experience=written.experience,
        model=model,
        prompt_version=DRAFTING_PROMPT_VERSION,
    )
    after = newest_numbers(session, project.id).get(draft.id, 0)
    return add_revision(session, draft, new, after=after, text=desk.text).id


@tracked_job(max_retries=2, time_limit_seconds=PREPARE_SECONDS)
def rewrite_draft(
    session: Session, run: Run, draft_id: str, based_on: int, action: str, tone: str | None
) -> None:
    """Let the AI rewrite the version a person was looking at, then verify the result."""
    draft = session.get(ReplyDraft, uuid.UUID(draft_id))
    if draft is None:
        raise RunFailed("not_found", "This draft no longer exists.")
    run.result_id = draft.id
    kind = DraftKind(draft.kind)
    project = session.get_one(ReplyProject, draft.project_id)
    user_id = session.get_one(JobRun, run.id).started_by
    present = newest_revision(session, draft)
    if present.number != based_on:
        raise draft_changed()
    desk = read_desk(session, project)
    if missing := what_is_missing(desk):
        raise RunFailed("something_missing", missing[0].message)
    findings = find_findings(session, project.id)
    if findings is None or present.text is None:
        raise RunFailed("no_research", "Prepare the research again first.")
    others = [one for one in drafts_of(session, project.id).values() if one.id != draft.id]
    newest = newest_revisions(session, others)
    other_text = next((newest[one.id].text for one in others if one.id in newest), None)
    parts = take_apart(
        present.text, statement=desk.context.disclosure, experience=present.experience
    )
    brief = ReplyBrief(
        assignment=assignment_for(session, desk, findings), present=parts, other_draft=other_text
    )
    order = RewriteOrder(kind=kind, action=Rewrite(action), tone=Tone(tone) if tone else None)
    run.report("writing_drafts")
    result = perform(
        session,
        run,
        REPLY_WRITER,
        objective=WriteReply(rewrite=order),
        context=brief,
        facts=given(desk.facts),
    ).value
    (written,) = result.written

    require_same_text(session, desk)
    require_same_rules(session, project, desk)
    if newest_numbers(session, project.id).get(draft.id) != based_on:
        raise draft_changed()
    change = CHANGES[Rewrite(action)]
    revision_id = save_written(session, project, desk, kind, written, change, user_id, result.model)
    run.report("verifying")
    session.commit()
    llm = metered_llm(session, build_llm(Settings()))
    verify_revision(session, llm, revision_id)


@tracked_job(max_retries=2)
def check_revision(session: Session, run: Run, revision_id: str) -> None:
    """Verify what a person wrote."""
    run.result_id = uuid.UUID(revision_id)
    run.report("verifying")
    # Counted, but no plan limit stops it: an unchecked reply cannot be approved.
    llm = metered_llm(session, build_llm(Settings()))
    verify_revision(session, llm, uuid.UUID(revision_id))
