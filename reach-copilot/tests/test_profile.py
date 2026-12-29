import json
from concurrent.futures import ThreadPoolExecutor

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.actions import Action
from reach_copilot.audit.models import AuditLog
from reach_copilot.errors import ApiError
from reach_copilot.models import Role
from reach_copilot.profile.facts import ConfirmedProfile, ProductFacts
from reach_copilot.profile.models import (
    Competitor,
    Keyword,
    Origin,
    Product,
    SearchQuery,
    Subreddit,
)
from reach_copilot.profile.service import confirm_profile

LISTS = ["competitors", "keywords", "search-queries", "subreddits"]
EMPTY = ProductFacts().model_dump(mode="json")


def path(organization, rest):
    return f"/api/v1/organizations/{organization.id}/{rest}"


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


def add(client, organization, name, *texts):
    response = client.post(path(organization, name), json={"items": list(texts)})
    assert response.status_code == 201, response.text
    return response.json()


def texts(client, organization, name, **params):
    response = client.get(path(organization, name), params=params)
    assert response.status_code == 200, response.text
    return [item["text"] for item in response.json()["items"]]


def confirmed(**changes):
    values = {
        "product": {
            "company_name": {"text": "Acme", "origin": "website"},
            "core_features": [
                {"text": "Shared inbox", "origin": "website"},
                {"text": "Reports", "origin": "ai_suggestion"},
            ],
        },
        "competitors": [{"text": "Rival", "origin": "ai_suggestion"}],
        "keywords": [{"text": "help desk", "origin": "ai_suggestion"}],
        "search_queries": [{"text": "best help desk for startups", "origin": "user"}],
        "subreddits": [{"text": "https://reddit.com/r/SaaS/", "origin": "ai_suggestion"}],
    }
    return ConfirmedProfile.model_validate(values | changes)


# The product profile


def test_an_empty_profile_has_version_0(owner, first):
    assert owner.get(path(first, "product")).json() == {
        "version": 0,
        "updated_at": None,
        "facts": EMPTY,
    }


def test_saved_facts_are_marked_as_from_the_user(owner, first):
    body = {
        "version": 0,
        "company_name": "  Acme   Inc ",
        "description": "One  line\r\nand another",
        "public_pricing": ["Pro: $29 a month", "pro:  $29 a month"],
    }
    saved = owner.patch(path(first, "product"), json=body)

    assert saved.status_code == 200
    assert saved.json()["version"] == 1
    facts = owner.get(path(first, "product")).json()["facts"]
    assert facts == EMPTY | {
        "company_name": {"text": "Acme Inc", "origin": "user"},
        "description": {"text": "One line\nand another", "origin": "user"},
        "public_pricing": [{"text": "Pro: $29 a month", "origin": "user"}],
    }


def test_unchanged_facts_keep_their_origin(owner, first, session_for):
    session = session_for(first)
    confirm_profile(session, confirmed(), version=0)
    session.commit()

    body = {"version": 1, "core_features": ["Reports", "Shared inbox for teams"]}
    facts = owner.patch(path(first, "product"), json=body).json()["facts"]

    assert facts["company_name"] == {"text": "Acme", "origin": "website"}
    assert facts["core_features"] == [
        {"text": "Reports", "origin": "ai_suggestion"},
        {"text": "Shared inbox for teams", "origin": "user"},
    ]


def test_an_emptied_field_is_cleared(owner, first):
    owner.patch(path(first, "product"), json={"version": 0, "category": "CRM"})

    facts = owner.patch(path(first, "product"), json={"version": 1, "category": " "}).json()

    assert facts["facts"]["category"] is None


def test_an_edit_of_an_old_version_is_refused(owner, first):
    assert owner.patch(path(first, "product"), json={"version": 0, "category": "CRM"}).is_success

    late = owner.patch(path(first, "product"), json={"version": 0, "category": "ERP"})

    assert (late.status_code, late.json()["error"]["code"]) == (409, "profile_changed")
    current = owner.get(path(first, "product")).json()
    assert (current["version"], current["facts"]["category"]["text"]) == (1, "CRM")


def test_only_one_of_several_edits_at_once_is_saved(owner, first, session):
    def save(number):
        body = {"version": 0, "category": f"Category {number}"}
        return owner.patch(path(first, "product"), json=body).status_code

    with ThreadPoolExecutor(5) as pool:
        statuses = list(pool.map(save, range(5)))

    assert sorted(statuses) == [200, 409, 409, 409, 409]
    assert session.scalar(select(func.count()).select_from(Product)) == 1


@pytest.mark.parametrize(
    "change",
    [
        {"company_name": "x" * 201},
        {"description": "x" * 3001},
        {"category": "bad\u0000text"},
        {"category": "\ud800x"},
        {"category": "!!!"},
        {"use_cases": ["fine", " "]},
        {"use_cases": [f"case {n}" for n in range(31)]},
        {"product": "unknown field"},
        {"version": None},
        {"version": -1},
        {"version": 10**12},
    ],
)
def test_bad_product_facts_are_refused(owner, first, change):
    # Escaped by hand, because the client cannot send broken Unicode.
    response = owner.patch(
        path(first, "product"),
        content=json.dumps({"version": 0} | change),
        headers={"Content-Type": "application/json"},
    )

    expected = 409 if change == {"version": 10**12} else 422
    assert response.status_code == expected
    assert owner.get(path(first, "product")).json()["version"] == 0


# The four lists


@pytest.mark.parametrize("name", LISTS)
def test_items_can_be_added_paused_and_removed(owner, first, name):
    result = add(owner, first, name, "Alpha", "beta", " ALPHA ")
    assert len(result["added"]) == 2
    assert result["already_present"] == 1
    assert {(item["origin"], item["active"]) for item in result["added"]} == {("user", True)}
    alpha, beta = result["added"]

    paused = owner.patch(path(first, f"{name}/{alpha['id']}"), json={"active": False}).json()
    assert paused == alpha | {"active": False}
    assert texts(owner, first, name, active=True) == [beta["text"]]
    assert texts(owner, first, name, active=False) == [alpha["text"]]

    assert owner.delete(path(first, f"{name}/{beta['id']}")).status_code == 204
    assert owner.delete(path(first, f"{name}/{beta['id']}")).status_code == 404
    assert texts(owner, first, name) == [alpha["text"]]


def test_case_and_spacing_do_not_make_a_new_item(owner, first):
    add(owner, first, "keywords", "Sales  Tool", "Caf\u00e9")

    assert add(owner, first, "keywords", " sales tool ", "CAFE\u0301") == {
        "added": [],
        "already_present": 2,
    }
    assert texts(owner, first, "keywords") == ["Caf\u00e9", "Sales Tool"]


def test_the_database_refuses_repeats_too(session, organizations):
    first, second = organizations
    session.add(Keyword(organization_id=first.id, text="CRM", origin=Origin.USER))
    session.add(Keyword(organization_id=second.id, text="crm", origin=Origin.USER))
    session.commit()

    session.add(Keyword(organization_id=first.id, text="crm ", origin=Origin.USER))
    with pytest.raises(IntegrityError):
        session.commit()


def test_items_added_at_once_are_not_repeated(owner, first):
    def save(_number):
        response = owner.post(path(first, "keywords"), json={"items": ["crm", "erp"]})
        return response.status_code, len(response.json()["added"])

    with ThreadPoolExecutor(5) as pool:
        results = list(pool.map(save, range(5)))

    assert sorted(results) == [(201, 0)] * 4 + [(201, 2)]


def test_editing_an_item(owner, first, session):
    session.add(Keyword(organization_id=first.id, text="crm", origin=Origin.AI_SUGGESTION))
    session.commit()
    add(owner, first, "keywords", "erp")
    crm = owner.get(path(first, "keywords")).json()["items"][0]
    address = path(first, f"keywords/{crm['id']}")
    assert crm["origin"] == "ai_suggestion"

    taken = owner.patch(address, json={"text": " ERP"})
    assert (taken.status_code, taken.json()["error"]["code"]) == (409, "already_exists")

    changed = owner.patch(address, json={"text": "CRM"}).json()
    assert (changed["text"], changed["origin"]) == ("CRM", "user")


def test_lists_are_searched_and_paged(owner, first):
    add(owner, first, "keywords", *[f"Tool {n:02}" for n in range(12)], "100% free")

    page = owner.get(path(first, "keywords"), params={"search": "TOOL ", "page": 2, "page_size": 5})
    body = page.json()
    assert [item["text"] for item in body["items"]] == [f"Tool {n:02}" for n in range(5, 10)]
    assert (body["total"], body["page"], body["page_size"]) == (12, 2, 5)

    assert texts(owner, first, "keywords", search="0%") == ["100% free"]
    assert len(texts(owner, first, "keywords", search="")) == 13
    for bad in ({"search": "a\x00b"}, {"page": 0}, {"page": 10**30}, {"page_size": 101}):
        assert owner.get(path(first, "keywords"), params=bad).status_code == 422


@pytest.mark.parametrize(
    ("name", "bad"),
    [
        ("competitors", "x" * 101),
        ("keywords", "x" * 101),
        ("keywords", "\u200b"),
        ("search-queries", "x" * 201),
        ("subreddits", "not a subreddit"),
        ("subreddits", "https://example.com/r/saas"),
    ],
)
def test_one_bad_item_stops_the_whole_request(owner, first, name, bad):
    response = owner.post(path(first, name), json={"items": ["good", bad]})

    assert response.status_code == 422
    assert [field["field"] for field in response.json()["error"]["fields"]] == ["items.1"]
    assert bad not in response.text
    assert texts(owner, first, name) == []


def test_a_full_list_accepts_no_more(owner, first):
    add(owner, first, "competitors", *[f"Rival {n}" for n in range(50)])

    full = owner.post(path(first, "competitors"), json={"items": ["One more"]})

    assert (full.status_code, full.json()["error"]["code"]) == (409, "limit_reached")
    assert add(owner, first, "competitors", "rival 1")["already_present"] == 1


def test_subreddits_are_saved_in_one_spelling(owner, first):
    result = add(owner, first, "subreddits", "r/SaaS", "https://old.reddit.com/r/saas/top", "saas")

    assert [item["text"] for item in result["added"]] == ["saas"]
    assert texts(owner, first, "subreddits", search="r/Sa") == ["saas"]


# Generated search queries


def generate(client, organization):
    response = client.post(path(organization, "search-queries/generate"))
    assert response.status_code == 200
    body = response.json()
    return [item["text"] for item in body["added"]], body["dropped"]


def query_id(client, organization, text):
    page = client.get(path(organization, "search-queries"), params={"search": text})
    return page.json()["items"][0]["id"]


def test_queries_are_generated_once(owner, first):
    add(owner, first, "search-queries", "RIVAL vs")
    add(owner, first, "keywords", "CRM")
    add(owner, first, "competitors", "Rival")

    assert texts(owner, first, "search-queries") == [
        "best CRM reddit",
        "Rival alternative reddit",
        "RIVAL vs",
        "switched from Rival",
    ]
    assert generate(owner, first) == ([], 0)
    origins = {
        item["text"]: item["origin"]
        for item in owner.get(path(first, "search-queries")).json()["items"]
    }
    assert origins["RIVAL vs"] == "user"
    assert origins["best CRM reddit"] == "generated"


def test_a_removed_query_does_not_come_back(owner, first):
    add(owner, first, "keywords", "crm")
    generate(owner, first)
    address = path(first, f"search-queries/{query_id(owner, first, 'best crm reddit')}")
    assert owner.delete(address).status_code == 204

    assert generate(owner, first) == ([], 0)

    # Someone can still add it by hand, and remove it again.
    add(owner, first, "search-queries", "Best CRM reddit")
    address = path(first, f"search-queries/{query_id(owner, first, 'best crm reddit')}")
    assert owner.delete(address).status_code == 204
    assert generate(owner, first) == ([], 0)


def test_the_original_of_an_edited_query_does_not_come_back(owner, first):
    add(owner, first, "keywords", "crm")
    generate(owner, first)
    address = path(first, f"search-queries/{query_id(owner, first, 'best crm reddit')}")

    edited = owner.patch(address, json={"text": "best cheap crm reddit"}).json()

    assert edited["origin"] == "user"
    assert generate(owner, first) == ([], 0)
    assert texts(owner, first, "search-queries") == ["best cheap crm reddit"]


def test_queries_of_a_paused_keyword_are_dropped_until_it_resumes(owner, first):
    crm, _ = add(owner, first, "keywords", "crm", "erp")["added"]
    add(owner, first, "search-queries", "my own search")
    owner.patch(path(first, f"keywords/{crm['id']}"), json={"active": False})

    assert texts(owner, first, "search-queries") == ["best erp reddit", "my own search"]
    assert generate(owner, first) == ([], 0)

    owner.patch(path(first, f"keywords/{crm['id']}"), json={"active": True})
    assert "best crm reddit" in texts(owner, first, "search-queries")


def test_queries_follow_an_edited_or_removed_keyword(owner, first):
    [crm] = add(owner, first, "keywords", "crm")["added"]
    address = path(first, f"keywords/{crm['id']}")

    owner.patch(address, json={"text": "erp"})
    assert texts(owner, first, "search-queries") == ["best erp reddit"]
    owner.delete(address)
    assert texts(owner, first, "search-queries") == []
    # A list that could not be saved leaves the queries alone too.
    add(owner, first, "keywords", "crm")
    refused = owner.post(path(first, "keywords"), json={"items": [f"k{n}" for n in range(100)]})
    assert refused.status_code == 409
    assert texts(owner, first, "search-queries") == ["best crm reddit"]


@pytest.mark.parametrize("name", LISTS)
def test_changes_to_the_lists_are_recorded_without_their_texts(owner, first, session, name):
    item, _ = add(owner, first, name, "alpha", "beta")["added"]
    add(owner, first, name, "alpha")  # Already there, so nothing changed.
    address = path(first, f"{name}/{item['id']}")
    owner.patch(address, json={"active": True})
    owner.patch(address, json={"active": False})
    owner.patch(address, json={"text": "gamma", "active": True})
    owner.delete(address)

    entries = session.scalars(select(AuditLog).order_by(AuditLog.number)).all()

    assert {entry.action for entry in entries} == {Action.DISCOVERY_LIST_CHANGED}
    assert {entry.details["list"] for entry in entries} == {name}
    assert [(entry.details["change"], entry.details["count"]) for entry in entries] == [
        ("added", 2),
        ("switched_off", 1),
        ("edited", 1),
        ("switched_on", 1),
        ("removed", 1),
    ]


def test_a_paused_generated_query_stays_paused(owner, first):
    [crm] = add(owner, first, "keywords", "crm")["added"]
    generate(owner, first)
    address = path(first, f"search-queries/{query_id(owner, first, 'crm')}")
    owner.patch(address, json={"active": False})

    owner.delete(path(first, f"keywords/{crm['id']}"))
    assert generate(owner, first) == ([], 0)
    add(owner, first, "keywords", "crm")
    assert generate(owner, first) == ([], 0)
    assert texts(owner, first, "search-queries", active=False) == ["best crm reddit"]


# Confirming onboarding


def test_confirming_saves_everything_with_its_origin(owner, first, session_for):
    session = session_for(first)
    confirm_profile(session, confirmed(), version=0)
    assert owner.get(path(first, "product")).json()["version"] == 0
    session.commit()

    assert owner.get(path(first, "product")).json()["version"] == 1
    for name, text, origin in [
        ("competitors", "Rival", "ai_suggestion"),
        ("keywords", "help desk", "ai_suggestion"),
        ("search-queries", "best help desk for startups", "user"),
        ("subreddits", "saas", "ai_suggestion"),
    ]:
        [item] = owner.get(path(first, name)).json()["items"]
        assert (item["text"], item["origin"]) == (text, origin)


def test_confirming_saves_nothing_when_one_part_fails(owner, first, session_for):
    add(owner, first, "subreddits", *[f"community_{n}" for n in range(100)])

    session = session_for(first)
    with pytest.raises(ApiError) as failure:
        confirm_profile(session, confirmed(), version=0)
    session.rollback()

    assert failure.value.code == "limit_reached"
    assert owner.get(path(first, "product")).json()["version"] == 0
    assert texts(owner, first, "keywords") == []


def test_confirming_again_needs_the_latest_version_and_keeps_the_lists(owner, first, session_for):
    session = session_for(first)
    confirm_profile(session, confirmed(), version=0)
    session.commit()
    add(owner, first, "keywords", "mine")

    with pytest.raises(ApiError) as failure:
        confirm_profile(session, confirmed(), version=0)
    session.rollback()
    assert failure.value.status == 409

    confirm_profile(session, confirmed(), version=1)
    session.commit()
    assert texts(owner, first, "keywords") == ["help desk", "mine"]


def test_a_confirmed_item_cannot_claim_to_be_generated():
    with pytest.raises(ValidationError):
        confirmed(search_queries=[{"text": "crm", "origin": "generated"}])


# Who may do what


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, first, role):
    client = client_for(first, role)
    views = 403 if role == Role.ANALYST else 200
    manages_lists = role in {Role.OWNER, Role.RESEARCHER}
    edits_product = role in {Role.OWNER, Role.RESEARCHER, Role.ADMIN}

    for name in ["product", *LISTS]:
        assert client.get(path(first, name)).status_code == views
    changed = client.patch(path(first, "product"), json={"version": 0})
    assert changed.status_code == (200 if edits_product else 403)
    missing = path(first, "keywords/00000000-0000-0000-0000-000000000000")
    for name in LISTS:
        added = client.post(path(first, name), json={"items": ["alpha"]})
        assert added.status_code == (201 if manages_lists else 403)
    assert client.patch(missing, json={}).status_code == (404 if manages_lists else 403)
    assert client.delete(missing).status_code == (404 if manages_lists else 403)
    generated = client.post(path(first, "search-queries/generate"))
    assert generated.status_code == (200 if manages_lists else 403)


@pytest.mark.parametrize(
    ("name", "model"),
    list(zip(LISTS, [Competitor, Keyword, SearchQuery, Subreddit], strict=True)),
)
def test_another_organizations_lists_are_out_of_reach(
    client_for, owner, organizations, session, name, model
):
    first, second = organizations
    [item] = add(owner, first, name, "alpha")["added"]
    stranger = client_for(second, Role.OWNER)

    assert stranger.get(path(first, name)).status_code == 404
    assert stranger.post(path(first, name), json={"items": ["beta"]}).status_code == 404
    # The same item, asked for through their own organization.
    own_path = path(second, f"{name}/{item['id']}")
    assert texts(stranger, second, name) == []
    assert stranger.patch(own_path, json={"active": False}).status_code == 404
    assert stranger.delete(own_path).status_code == 404

    row = session.scalars(select(model)).one()
    assert (row.organization_id, row.active) == (first.id, True)
    # Each organization has its own list, so the same text is allowed.
    assert len(add(stranger, second, name, "alpha")["added"]) == 1


def test_another_organizations_product_and_queries_are_out_of_reach(
    client_for, owner, organizations
):
    first, second = organizations
    owner.patch(path(first, "product"), json={"version": 0, "category": "CRM"})
    add(owner, first, "keywords", "crm")
    generate(owner, first)
    owner.delete(path(first, f"search-queries/{query_id(owner, first, 'crm')}"))
    stranger = client_for(second, Role.OWNER)

    assert stranger.get(path(first, "product")).status_code == 404
    assert stranger.patch(path(first, "product"), json={"version": 1}).status_code == 404
    assert stranger.post(path(first, "search-queries/generate")).status_code == 404
    assert stranger.get(path(second, "product")).json()["version"] == 0
    assert generate(stranger, second) == ([], 0)

    # A query removed in one organization is still generated in another.
    add(stranger, second, "keywords", "crm")
    assert texts(stranger, second, "search-queries") == ["best crm reddit"]
    assert texts(owner, first, "search-queries") == []
