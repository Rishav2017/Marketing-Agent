"""Saving profile facts. These functions never commit: the caller does, once, at the end."""

import uuid
from collections.abc import Callable, Iterable
from dataclasses import dataclass

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from reach_copilot.errors import ApiError
from reach_copilot.models import Organization
from reach_copilot.platforms import get_adapter
from reach_copilot.platforms.base import Platform
from reach_copilot.profile import facts
from reach_copilot.profile.facts import ConfirmedProfile, ProductFacts
from reach_copilot.profile.models import (
    Competitor,
    Keyword,
    Origin,
    Product,
    ProfileItem,
    RemovedSearchQuery,
    SearchQuery,
    Subreddit,
)
from reach_copilot.profile.text import make_key, subreddit_name


@dataclass(frozen=True)
class ItemList[Item: ProfileItem]:
    """The rules of one of the four lists."""

    model: type[Item]
    one: str
    many: str
    max_items: int
    clean: Callable[[str], str]


COMPETITORS = ItemList(
    Competitor, "competitor", "competitors", facts.MAX_COMPETITORS, facts.clean_term
)
KEYWORDS = ItemList(Keyword, "keyword", "keywords", facts.MAX_KEYWORDS, facts.clean_term)
SEARCH_QUERIES = ItemList(
    SearchQuery, "search query", "search queries", facts.MAX_SEARCH_QUERIES, facts.clean_query
)
SUBREDDITS = ItemList(Subreddit, "subreddit", "subreddits", facts.MAX_SUBREDDITS, subreddit_name)


def lock_profile(session: Session) -> None:
    """Let one request at a time change an organization's profile, until it commits.

    This keeps the version check, the limits and the duplicate checks exact.
    """
    session.execute(select(Organization.id).with_for_update(key_share=True))


def get_product(session: Session) -> Product | None:
    return session.scalar(
        select(Product)
        .order_by(Product.created_at, Product.id)
        .limit(1)
        .execution_options(populate_existing=True)
    )


def save_product(session: Session, product_facts: ProductFacts, *, version: int) -> Product:
    """Save the facts if `version` is still the current one. It is 0 before the first save."""
    lock_profile(session)
    product = get_product(session)
    if version != (product.version if product else 0):
        raise ApiError(
            409,
            "profile_changed",
            "Someone else changed the product profile. Load the latest version and try again.",
        )
    if product is None:
        product = Product()
        session.add(product)
    product.facts = product_facts.model_dump(mode="json")
    product.version = version + 1
    session.flush()
    return product


def add_items[Item: ProfileItem](
    session: Session, items: ItemList[Item], new: Iterable[tuple[str, Origin]]
) -> list[Item]:
    """Add cleaned texts and return the new rows. Ones already in the list stay as they are."""
    lock_profile(session)
    model = items.model
    wanted: dict[str, tuple[str, Origin]] = {}
    for text, origin in new:
        wanted.setdefault(make_key(text), (text, origin))
    present = set(session.scalars(select(model.key).where(model.key.in_(wanted))))
    added = []
    for key, (text, origin) in wanted.items():
        if key not in present:
            row = model()
            row.text, row.origin = text, origin
            added.append(row)
    count = session.scalar(select(func.count()).select_from(model)) or 0
    if added and count + len(added) > items.max_items:
        raise ApiError(
            409, "limit_reached", f"You can have at most {items.max_items} {items.many}."
        )
    session.add_all(added)
    session.flush()
    return added


def find_item[Item: ProfileItem](
    session: Session, items: ItemList[Item], item_id: uuid.UUID
) -> Item:
    item = session.get(items.model, item_id)
    if item is None:
        raise ApiError(404, "not_found", f"This {items.one} was not found.")
    return item


def edit_item[Item: ProfileItem](
    session: Session,
    items: ItemList[Item],
    item_id: uuid.UUID,
    *,
    text: str | None = None,
    active: bool | None = None,
) -> Item:
    lock_profile(session)
    item = find_item(session, items, item_id)
    if active is not None:
        item.active = active
    if text is not None and text != item.text:
        key = make_key(text)
        if key != item.key:
            if session.scalar(select(items.model.id).where(items.model.key == key)):
                raise ApiError(409, "already_exists", f"You already have this {items.one}.")
            if item.origin == Origin.GENERATED:
                remember_removed_query(session, item.key)
        item.text = text
        item.origin = Origin.USER
    session.flush()
    return item


def remove_item[Item: ProfileItem](
    session: Session, items: ItemList[Item], item_id: uuid.UUID
) -> None:
    lock_profile(session)
    item = find_item(session, items, item_id)
    if isinstance(item, SearchQuery):
        remember_removed_query(session, item.key)
    session.delete(item)
    session.flush()


def remember_removed_query(session: Session, key: str) -> None:
    known = select(RemovedSearchQuery.id).where(RemovedSearchQuery.key == key)
    if session.scalar(known) is None:
        session.add(RemovedSearchQuery(key=key))


def generate_queries(session: Session) -> tuple[list[SearchQuery], int]:
    """Bring generated queries in line with the active keywords and competitors.

    Returns the new queries and how many old ones were dropped, because their keyword or
    competitor was paused, changed or removed. Queries a person removed stay removed, and
    queries a person wrote or paused are left alone.
    """
    lock_profile(session)
    texts = get_adapter(Platform.REDDIT).search_queries(
        session.scalars(select(Keyword.text).where(Keyword.active).order_by(Keyword.key)),
        session.scalars(select(Competitor.text).where(Competitor.active).order_by(Competitor.key)),
    )
    wanted = {make_key(text): text for text in texts}

    outdated = session.scalars(
        select(SearchQuery).where(
            SearchQuery.origin == Origin.GENERATED,
            SearchQuery.active,
            SearchQuery.key.not_in(wanted),
        )
    ).all()
    for query in outdated:
        session.delete(query)
    session.flush()

    removed = set(session.scalars(select(RemovedSearchQuery.key)))
    added = add_items(
        session,
        SEARCH_QUERIES,
        [(text, Origin.GENERATED) for key, text in wanted.items() if key not in removed],
    )
    return added, len(outdated)


def confirm_profile(session: Session, profile: ConfirmedProfile, *, version: int) -> Product:
    """Save everything a person confirmed during onboarding, or nothing if any part fails.

    `version` is the product version the person was looking at, 0 the first time. List
    items are added to those already saved; nothing is taken off the lists. Commit
    afterwards; on an error, close or roll back the session.
    """
    product = save_product(session, profile.product, version=version)
    add_items(session, COMPETITORS, [(item.text, item.origin) for item in profile.competitors])
    add_items(session, KEYWORDS, [(item.text, item.origin) for item in profile.keywords])
    add_items(
        session, SEARCH_QUERIES, [(item.text, item.origin) for item in profile.search_queries]
    )
    add_items(session, SUBREDDITS, [(item.text, item.origin) for item in profile.subreddits])
    return product
