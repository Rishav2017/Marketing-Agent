"""Approved texts about the made-up product, indexed the way the app's worker does it."""

from reach_copilot.audit.actions import Action, KnowledgeSourceChanged, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.demo.base import Demo
from reach_copilot.knowledge.indexing import index_version
from reach_copilot.knowledge.models import Category, KnowledgeSource, SourceKind
from reach_copilot.knowledge.sources import add_sources, content_key
from reach_copilot.models import Role
from reach_copilot.settings import Settings

TEXTS = {
    ("[Demo] How assignments work", Category.PRODUCT_DOCS): (
        "Demo data about a made-up product.\n\n"
        "In Example Desk, every email can be assigned to one person. While someone is writing an"
        " answer, the others see their name on the conversation, so nobody answers twice.\n\n"
        "Private notes beside a conversation are never sent to the customer."
    ),
    ("[Demo] Pricing and trial", Category.FAQ): (
        "Demo data about a made-up product.\n\n"
        "Example Desk costs $12 per person per month. The trial lasts 14 days.\n\n"
        "There is no free plan."
    ),
    ("[Demo] What we do not do", Category.INTERNAL): (
        "Demo data about a made-up product.\n\n"
        "Example Desk has no phone support channel and no chat widget. Teams that need detailed"
        " reports are better served by a full help desk."
    ),
}


def add(demo: Demo) -> None:
    session, researcher = demo.session, demo.access(Role.RESEARCHER)
    sources = [text_source(name, category, text) for (name, category), text in TEXTS.items()]
    versions = add_sources(session, Settings(), sources)
    for source in sources:
        record(
            researcher,
            Action.KNOWLEDGE_SOURCE_ADDED,
            Target(TargetType.KNOWLEDGE_SOURCE, source.id),
            KnowledgeSourceChanged(kind=source.kind),
        )
    version_ids = [str(version.id) for version in versions]
    session.commit()
    # If this is cut off, the sources stay and can be indexed again in the app.
    for version_id in version_ids:
        index_version.work(session, version_id)


def text_source(name: str, category: Category, text: str) -> KnowledgeSource:
    data = text.encode()
    return KnowledgeSource(
        kind=SourceKind.TEXT,
        category=category,
        name=name,
        content_key=content_key(SourceKind.TEXT, data),
        original=data,
        size_bytes=len(data),
    )
