"""Reading and changing the product profile and the four discovery lists.

Clients send plain texts. The server decides the origin: anything a person typed or
changed is "user", and an unchanged product fact keeps the origin it had.
"""

import uuid
from collections.abc import Callable
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query
from fastapi.exceptions import RequestValidationError
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field
from sqlalchemy import func, select

from reach_copilot.audit.actions import Action, DiscoveryListChanged, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.profile.facts import (
    MAX_FACTS_PER_LIST,
    Description,
    Name,
    ProductFacts,
    Sentence,
)
from reach_copilot.profile.models import Origin, Product, ProfileItem
from reach_copilot.profile.service import (
    COMPETITORS,
    KEYWORDS,
    SEARCH_QUERIES,
    SUBREDDITS,
    ItemList,
    add_items,
    edit_item,
    find_item,
    generate_queries,
    get_product,
    lock_profile,
    remove_item,
    save_product,
)
from reach_copilot.profile.suggestion_router import router as suggestion_router
from reach_copilot.profile.text import make_key, one_line

product_router = organization_router("/product", tags=["profile"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanManageLists = Annotated[Access, allow(Permission.MANAGE_DISCOVERY)]
CanEditProduct = Annotated[Access, allow(Permission.MANAGE_SETTINGS, Permission.MANAGE_DISCOVERY)]


def blank_to_none(value: Any) -> Any:
    return None if isinstance(value, str) and not value.strip() else value


# An emptied form field clears the fact.
EmptyIsNone = BeforeValidator(blank_to_none)
Sentences = Annotated[list[Sentence], Field(max_length=MAX_FACTS_PER_LIST)]


class ProductChanges(BaseModel):
    """Only the facts that are sent change. A list replaces the whole old list."""

    model_config = ConfigDict(extra="forbid")

    # The version these changes were based on, 0 if nothing was saved yet.
    version: Annotated[int, Field(ge=0)]
    company_name: Annotated[Name | None, EmptyIsNone] = None
    product_name: Annotated[Name | None, EmptyIsNone] = None
    description: Annotated[Description | None, EmptyIsNone] = None
    category: Annotated[Name | None, EmptyIsNone] = None
    value_proposition: Annotated[Sentence | None, EmptyIsNone] = None
    core_features: Sentences = []
    target_audience: Sentences = []
    customer_problems: Sentences = []
    use_cases: Sentences = []
    differentiators: Sentences = []
    public_pricing: Sentences = []


class ProductView(BaseModel):
    version: int
    updated_at: datetime | None
    facts: ProductFacts


def product_view(product: Product | None) -> ProductView:
    if product is None:
        return ProductView(version=0, updated_at=None, facts=ProductFacts())
    return ProductView(
        version=product.version,
        updated_at=product.updated_at,
        facts=ProductFacts.model_validate(product.facts),
    )


@product_router.get("")
def read_product(access: CanView) -> ProductView:
    """Version 0 with no facts means nothing was saved yet."""
    return product_view(get_product(access.session))


@product_router.patch("")
def update_product(body: ProductChanges, access: CanEditProduct) -> ProductView:
    lock_profile(access.session)
    product = get_product(access.session)
    new_facts = with_changes(product.facts if product else {}, body)
    saved = save_product(access.session, new_facts, version=body.version)
    view = product_view(saved)
    access.session.commit()
    return view


def with_changes(saved: dict[str, Any], changes: ProductChanges) -> ProductFacts:
    def sourced(text: str, old: list[dict[str, str]]) -> dict[str, str]:
        return next((fact for fact in old if fact["text"] == text), None) or {
            "text": text,
            "origin": Origin.USER,
        }

    result = dict(saved)
    for name, value in changes.model_dump(exclude_unset=True, exclude={"version"}).items():
        old = saved.get(name)
        if value is None:
            result[name] = None
        elif isinstance(value, str):
            result[name] = sourced(value, [old] if old else [])
        else:
            result[name] = [sourced(text, old or []) for text in value]
    return ProductFacts.model_validate(result)


class NewItems(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: Annotated[list[str], Field(min_length=1, max_length=100)]


class ItemChanges(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str | None = None
    active: bool | None = None


class ItemView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    text: str
    origin: Origin
    active: bool
    created_at: datetime


class ItemPage(BaseModel):
    items: list[ItemView]
    total: int
    page: int
    page_size: int


class AddedItems(BaseModel):
    added: list[ItemView]
    # How many were already in the list, or sent twice.
    already_present: int


class GeneratedQueries(BaseModel):
    added: list[ItemView]
    # Old generated queries whose keyword or competitor is paused or gone.
    dropped: int


def cleaned(clean: Callable[[str], str], text: str, *location: str | int) -> str:
    """Report a bad text the same way as any other invalid input."""
    try:
        return clean(text)
    except ValueError as error:
        problem = {
            "type": "value_error",
            "loc": ("body", *location),
            "msg": str(error),
            "input": text,
        }
        raise RequestValidationError([problem]) from None


ListName = Literal["competitors", "keywords", "search-queries", "subreddits"]
Change = Literal["added", "edited", "switched_on", "switched_off", "removed"]


def list_router[Item: ProfileItem](name: ListName, items: ItemList[Item]) -> APIRouter:
    """The same endpoints for each list."""
    router = organization_router(f"/{name}", tags=["profile"])
    model = items.model

    def save(access: Access, *changes: Change, count: int = 1) -> None:
        """Commit a change, with the queries that follow from it."""
        if changes and items is not SEARCH_QUERIES:
            generate_queries(access.session)
        target = Target(TargetType.ORGANIZATION, access.organization_id)
        for change in changes:
            details = DiscoveryListChanged(list=name, change=change, count=count)
            record(access, Action.DISCOVERY_LIST_CHANGED, target, details)
        access.session.commit()

    @router.get("")
    def list_items(
        access: CanView,
        search: Annotated[
            Annotated[str, AfterValidator(one_line(200))] | None, EmptyIsNone, Query()
        ] = None,
        active: bool | None = None,
        page: Annotated[int, Query(ge=1, le=10_000)] = 1,
        page_size: Annotated[int, Query(ge=1, le=100)] = 50,
    ) -> ItemPage:
        """In alphabetical order. `active=false` shows the paused ones."""
        query = select(model)
        if search is not None:
            key = make_key(search)
            if items is SUBREDDITS:
                key = key.removeprefix("/").removeprefix("r/")
            query = query.where(model.key.contains(key, autoescape=True))
        if active is not None:
            query = query.where(model.active.is_(active))
        total = access.session.scalar(select(func.count()).select_from(query.subquery())) or 0
        rows = access.session.scalars(
            query.order_by(model.key).limit(page_size).offset((page - 1) * page_size)
        )
        return ItemPage(
            items=[ItemView.model_validate(row) for row in rows],
            total=total,
            page=page,
            page_size=page_size,
        )

    @router.post("", status_code=201)
    def add(body: NewItems, access: CanManageLists) -> AddedItems:
        """Add one or many. Nothing is added if any of them is not valid."""
        texts = [cleaned(items.clean, text, "items", i) for i, text in enumerate(body.items)]
        rows = add_items(access.session, items, [(text, Origin.USER) for text in texts])
        added = [ItemView.model_validate(row) for row in rows]
        changes: list[Change] = ["added"] if added else []
        save(access, *changes, count=len(added))
        return AddedItems(added=added, already_present=len(texts) - len(added))

    @router.patch("/{item_id}")
    def edit(item_id: uuid.UUID, body: ItemChanges, access: CanManageLists) -> ItemView:
        """Change the text, or pause and resume with `active`."""
        text = None if body.text is None else cleaned(items.clean, body.text, "text")
        lock_profile(access.session)
        item = find_item(access.session, items, item_id)
        old_text, was_active = item.text, item.active
        edit_item(access.session, items, item_id, text=text, active=body.active)
        view = ItemView.model_validate(item)
        changes: list[Change] = []
        if item.text != old_text:
            changes.append("edited")
        if item.active != was_active:
            changes.append("switched_on" if item.active else "switched_off")
        save(access, *changes)
        return view

    @router.delete("/{item_id}", status_code=204)
    def remove(item_id: uuid.UUID, access: CanManageLists) -> None:
        remove_item(access.session, items, item_id)
        save(access, "removed")

    return router


competitors_router = list_router("competitors", COMPETITORS)
keywords_router = list_router("keywords", KEYWORDS)
search_queries_router = list_router("search-queries", SEARCH_QUERIES)
subreddits_router = list_router("subreddits", SUBREDDITS)


@search_queries_router.post("/generate")
def generate(access: CanManageLists) -> GeneratedQueries:
    """Build queries from the active keywords and competitors. Safe to repeat.

    Changing those lists already does this. It is for lists saved in another way.
    """
    rows, dropped = generate_queries(access.session)
    added = [ItemView.model_validate(row) for row in rows]
    access.session.commit()
    return GeneratedQueries(added=added, dropped=dropped)


routers = [
    product_router,
    competitors_router,
    keywords_router,
    search_queries_router,
    subreddits_router,
    suggestion_router,
]
