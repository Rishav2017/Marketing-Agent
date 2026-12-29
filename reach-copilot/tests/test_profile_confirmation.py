import pytest
from sqlalchemy import select

from reach_copilot.models import Organization, Role
from reach_copilot.profile.models import ProfileSuggestion, SuggestionStatus

LISTS = ["competitors", "keywords", "search-queries", "subreddits"]


def path(organization, rest="profile-confirmation"):
    return f"/api/v1/organizations/{organization.id}/{rest}"


def item(text, origin="user"):
    return {"text": text, "origin": origin}


def body(**changes):
    return {
        "version": 0,
        "website_url": "https://acme.com",
        "product": {"company_name": item("Acme", "website")},
    } | changes


WITH_LISTS = {
    "competitors": [item("Rival", "ai_suggestion")],
    "keywords": [item("help desk")],
    "search_queries": [item("best help desk", "ai_suggestion")],
    "subreddits": [item("r/SaaS", "ai_suggestion")],
}


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def owner(client_for, first):
    return client_for(first, Role.OWNER)


@pytest.fixture
def suggest(session):
    """Saves a finished suggestion, as the background job would."""

    def save(organization, **lists):
        profile = {"product": {"company_name": item("Acme", "website")}} | lists
        session.add(
            ProfileSuggestion(
                organization_id=organization.id,
                website_url="acme.com",
                status=SuggestionStatus.READY,
                result={"profile": profile, "pages_read": [], "incomplete": False},
            )
        )
        session.commit()

    return save


def suggestion(client, organization):
    return client.get(path(organization, "profile-suggestion")).json()


def test_confirming_saves_everything_and_discards_the_suggestion(owner, first, suggest):
    suggest(first, competitors=[item("Rival", "ai_suggestion")])

    response = owner.post(path(first), json=body(**WITH_LISTS))

    assert response.status_code == 200, response.text
    assert response.json()["version"] == 1
    assert response.json()["facts"]["company_name"] == item("Acme", "website")
    assert owner.get(path(first, "")[:-1]).json()["website_url"] == "https://acme.com"
    saved = [owner.get(path(first, name)).json()["items"][0] for name in LISTS]
    assert [(row["text"], row["origin"]) for row in saved] == [
        ("Rival", "ai_suggestion"),
        ("help desk", "user"),
        ("best help desk", "ai_suggestion"),
        ("saas", "ai_suggestion"),
    ]
    # The queries built from the confirmed terms are there too.
    queries = owner.get(path(first, "search-queries")).json()["items"]
    assert [row["text"] for row in queries if row["origin"] == "generated"] == [
        "best help desk reddit",
        "Rival alternative reddit",
        "Rival vs",
        "switched from Rival",
    ]
    assert suggestion(owner, first) is None


@pytest.mark.parametrize(
    ("change", "status", "field"),
    [
        ({"version": 3}, 409, None),
        ({"website_url": "http://127.0.0.1"}, 422, "website_url"),
        ({"website_url": ""}, 422, "website_url"),
        ({"subreddits": [item("saas"), item("not one!")]}, 422, "subreddits.1.text"),
        ({"keywords": [item("crm") | {"quote": "crm"}]}, 422, "keywords.0.quote"),
    ],
)
def test_nothing_changes_when_a_part_is_refused(owner, first, suggest, change, status, field):
    suggest(first)

    response = owner.post(path(first), json=body(**(WITH_LISTS | change)))

    assert response.status_code == status, response.text
    if field:
        assert [problem["field"] for problem in response.json()["error"]["fields"]] == [field]
    assert owner.get(path(first, "product")).json()["version"] == 0
    assert owner.get(path(first, "keywords")).json()["total"] == 0
    assert owner.get(path(first, "")[:-1]).json()["website_url"] is None
    assert suggestion(owner, first)["status"] == "ready"


def test_an_admin_saves_the_facts_and_leaves_the_lists_for_others(
    client_for, owner, first, suggest
):
    suggest(first, keywords=[item("crm", "ai_suggestion")])
    admin = client_for(first, Role.ADMIN)

    refused = admin.post(path(first), json=body(keywords=[item("crm")]))
    assert refused.status_code == 403
    assert admin.get(path(first, "product")).json()["version"] == 0

    assert admin.post(path(first), json=body()).status_code == 200
    left = suggestion(owner, first)["result"]["profile"]
    assert left["product"]["company_name"] is None
    assert [keyword["text"] for keyword in left["keywords"]] == ["crm"]

    # A Researcher takes over, and then nothing is left.
    researcher = client_for(first, Role.RESEARCHER)
    done = researcher.post(path(first), json=body(version=1, keywords=[item("crm")]))
    assert done.status_code == 200
    assert suggestion(owner, first) is None


def test_an_admin_leaves_no_suggestion_without_lists(client_for, first, suggest):
    suggest(first)
    admin = client_for(first, Role.ADMIN)
    assert admin.post(path(first), json=body()).status_code == 200
    assert suggestion(admin, first) is None


@pytest.mark.parametrize("role", Role)
def test_roles(client_for, first, role):
    allowed = role in (Role.OWNER, Role.ADMIN, Role.RESEARCHER)
    response = client_for(first, role).post(path(first), json=body())
    assert response.status_code == (200 if allowed else 403)


def test_another_organization_is_out_of_reach(client_for, owner, organizations, suggest, session):
    first, second = organizations
    suggest(first)
    outsider = client_for(second, Role.OWNER)

    assert outsider.post(path(first), json=body()).status_code == 404
    assert outsider.post(path(second), json=body()).status_code == 200

    assert suggestion(owner, first)["status"] == "ready"
    assert owner.get(path(first, "product")).json()["version"] == 0
    websites = dict(session.execute(select(Organization.name, Organization.website_url)).all())
    assert websites == {"First": None, "Second": "https://acme.com"}
