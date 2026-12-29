import uuid
from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.models import OrganizationMember, Poster, Role, User
from reach_copilot.organizations.access import Access
from reach_copilot.organizations.permissions import permissions_for
from reach_copilot.policies.meaning import PublisherAccount
from reach_copilot.posters.disclosure import check_disclosure
from reach_copilot.posters.service import CannotPost, PostingIdentity, posting_identity
from reach_copilot.profile.facts import ProductFacts
from reach_copilot.profile.service import save_product

DISCLOSURE = "I work at First, so I'm biased."


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def publisher(client_for, first):
    return client_for(first, Role.PUBLISHER)


@pytest.fixture
def admin(client_for, first):
    return client_for(first, Role.ADMIN)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/posters{rest}"


def add(client, organization, **changes):
    body = {
        "name": "Ann Lee",
        "job_title": "Engineer",
        "reddit_username": "ann_lee",
        "disclosure": DISCLOSURE,
    }
    return client.post(path(organization), json=body | changes)


def edit(client, organization, poster, **changes):
    return client.patch(path(organization, f"/{poster['id']}"), json=changes)


def outcome(response):
    code = response.json()["error"]["code"] if response.status_code >= 400 else None
    return response.status_code, code


def disclosure_error(response):
    assert response.status_code == 422
    [field] = response.json()["error"]["fields"]
    assert field["field"] == "disclosure"
    return field["message"]


def identity_for(session_for, session, client, organization):
    """What task 6.x gets for this signed-in person."""
    session.rollback()
    roles = session.scalar(
        select(OrganizationMember.roles).where(OrganizationMember.user_id == client.user_id)
    )
    roles = tuple(Role(role) for role in roles)
    user = session.get(User, client.user_id)
    scoped = session_for(organization)
    return posting_identity(Access(organization.id, user, roles, permissions_for(roles), scoped))


# The disclosure statement


@pytest.mark.parametrize(
    ("text", "employer"),
    [
        ("I work at Acme, so I'm biased.", "Acme"),
        ("  Disclosure: I'm  an employee of ACME ", "Acme, Inc."),
        ("I’m the founder of Acme.io, so take this with salt", "Acme.io"),
        ("I'm not neutral, I work for Acme", "Acme Private Limited"),
        ("Acme is our product", "Acme"),
        ("I am a co-founder of Café Noir", "CAFÉ NOIR"),
    ],
)
def test_real_disclosures_are_accepted(text, employer):
    assert check_disclosure(text, employer) == " ".join(text.split())


@pytest.mark.parametrize(
    ("text", "message"),
    [
        ("   ", "Enter some text"),
        ("I, Acme", "at least 10"),
        ("I work at Acme" + " really" * 40, "at most 200"),
        ("I work at Acme https://acme.example", "links"),
        ("I work at a software company", "Name your employer, Acme"),
        ("I work at Acmeville Foods", "Name your employer, Acme"),
        ("Employee of Acme writing here", "about yourself"),
        ("I really love using Acme", "how you are connected"),
        ("I don't work at Acme at all", "as if you do not"),
        ("I'm not an employee of Acme", "as if you do not"),
        ("I'm a former employee of Acme", "as if you do not"),
    ],
)
def test_statements_that_do_not_disclose_are_refused(text, message):
    with pytest.raises(ValueError, match=message):
        check_disclosure(text, "Acme")


def test_the_employer_is_the_confirmed_company_name(session_for, publisher, first):
    assert "First" in disclosure_error(add(publisher, first, disclosure="I work at Acme Labs."))
    with session_for(first) as scoped:
        facts = ProductFacts.model_validate({"company_name": {"text": "Acme", "origin": "user"}})
        save_product(scoped, facts, version=0)
        scoped.commit()

    assert "Acme" in disclosure_error(add(publisher, first))
    assert add(publisher, first, disclosure="I work at Acme Labs.").status_code == 201


def test_a_disclosure_cannot_be_left_out_or_removed(session, publisher, first):
    assert "characters" not in disclosure_error(add(publisher, first, disclosure=""))
    body = {"name": "Ann", "job_title": "Engineer", "reddit_username": "ann_lee"}
    disclosure_error(publisher.post(path(first), json=body))
    poster = add(publisher, first).json()

    for value in (None, "", "Just a happy customer"):
        disclosure_error(edit(publisher, first, poster, disclosure=value))
    with pytest.raises(IntegrityError, match="disclosure_required"):
        session.execute(update(Poster).values(disclosure=None))
    session.rollback()
    assert session.scalar(select(Poster.disclosure)) == DISCLOSURE


# Adding and editing


def test_a_publisher_manages_their_own_identity(publisher, first):
    response = add(
        publisher, first, reddit_username=" /u/Ann_Lee ", account={"age_days": 400, "karma": 90}
    )

    assert response.status_code == 201
    poster = response.json()
    today = datetime.now(UTC).date().isoformat()
    assert poster["reddit_username"] == "Ann_Lee"
    assert poster["user_id"] == str(publisher.user_id)
    assert poster["account"] == {"age_days": 400, "karma": 90, "entered_on": today}
    assert (poster["active"], poster["problem"]) == (True, None)

    changed = edit(publisher, first, poster, name="Changed", disclosure="I love First a lot")
    assert outcome(changed) == (422, "validation_error")
    assert publisher.get(path(first)).json()["items"] == [poster]
    changed = edit(publisher, first, poster, name="Ann B. Lee")
    assert changed.json() == poster | {
        "name": "Ann B. Lee",
        "updated_at": changed.json()["updated_at"],
    }
    assert publisher.get(path(first)).json() == {"items": [changed.json()], "total": 1}


def test_a_publisher_cannot_see_or_touch_anyone_else(client_for, publisher, admin, first):
    other = client_for(first, Role.PUBLISHER)
    poster = add(other, first).json()

    assert publisher.get(path(first)).json() == {"items": [], "total": 0}
    assert outcome(edit(publisher, first, poster, name="X1")) == (404, "poster_not_found")
    off = publisher.post(path(first, f"/{poster['id']}/deactivate"))
    assert outcome(off) == (404, "poster_not_found")
    assert outcome(add(publisher, first, user_id=str(other.user_id))) == (403, "not_allowed")
    assert admin.get(path(first)).json()["items"] == [poster]


def test_admins_manage_all_but_do_not_enter_account_facts(publisher, admin, first):
    theirs = str(publisher.user_id)
    facts = {"age_days": 1, "karma": 1}
    refused = (403, "own_account_only")
    assert outcome(add(admin, first, user_id=theirs, account=facts)) == refused
    poster = add(admin, first, user_id=theirs).json()

    assert poster["user_id"] == theirs
    assert edit(admin, first, poster, job_title="Designer").json()["job_title"] == "Designer"
    assert outcome(edit(admin, first, poster, account=facts)) == refused
    assert edit(publisher, first, poster, account=facts).json()["account"]["karma"] == 1


def test_identities_are_only_for_members_who_publish(client_for, admin, organizations):
    first, second = organizations
    reviewer = client_for(first, Role.REVIEWER)
    outsider = client_for(second, Role.PUBLISHER)

    for user_id in (outsider.user_id, uuid.uuid4()):
        response = add(admin, first, user_id=str(user_id))
        assert outcome(response) == (404, "member_not_found")
    for user_id in (reviewer.user_id, admin.user_id):
        response = add(admin, first, user_id=str(user_id))
        assert outcome(response) == (409, "not_a_publisher")


@pytest.mark.parametrize("role", [Role.RESEARCHER, Role.REVIEWER, Role.ANALYST])
def test_other_roles_have_no_access(client_for, publisher, first, role):
    client = client_for(first, role)
    poster = add(publisher, first).json()

    for response in (
        client.get(path(first)),
        add(client, first),
        edit(client, first, poster, name="Changed"),
        client.post(path(first, f"/{poster['id']}/deactivate")),
        client.post(path(first, f"/{poster['id']}/activate")),
    ):
        assert outcome(response) == (403, "not_allowed")


def test_another_organization_cannot_read_or_change_them(client_for, publisher, organizations):
    first, second = organizations
    outsider = client_for(second, Role.OWNER)
    poster = add(publisher, first).json()

    for organization in organizations:  # Through the other address, and through their own.
        assert edit(outsider, organization, poster, name="Changed").status_code == 404
        for action in ("activate", "deactivate"):
            address = path(organization, f"/{poster['id']}/{action}")
            assert outsider.post(address).status_code == 404
    assert outsider.get(path(first)).status_code == 404
    assert add(outsider, first).status_code == 404
    assert outsider.get(path(second)).json() == {"items": [], "total": 0}
    assert publisher.get(path(first)).json()["items"] == [poster]
    # The same Reddit username may be used in another organization.
    assert add(outsider, second, disclosure="I work at Second.").status_code == 201


def test_usernames_and_people_are_unique_in_an_organization(client_for, publisher, first):
    other = client_for(first, Role.PUBLISHER)
    add(publisher, first)

    assert outcome(add(other, first, reddit_username="u/ANN_LEE")) == (409, "username_taken")
    again = add(publisher, first, reddit_username="ann_two")
    assert outcome(again) == (409, "already_has_identity")
    poster = add(other, first, reddit_username="bob_1").json()
    taken = edit(other, first, poster, reddit_username="/U/Ann_Lee")
    assert outcome(taken) == (409, "username_taken")


@pytest.mark.parametrize(
    "changes",
    [
        {"reddit_username": "ab"},
        {"reddit_username": "ann lee"},
        {"reddit_username": "https://www.reddit.com/user/ann"},
        {"name": " "},
        {"job_title": None},
        {"account": {"age_days": -1, "karma": 5}},
        {"account": {"karma": 5}},
        {"password": "secret"},
    ],
)
def test_bad_values_are_refused(publisher, first, changes):
    assert add(publisher, first, **changes).status_code == 422


def test_another_username_clears_the_account_facts(publisher, first):
    poster = add(publisher, first, account={"age_days": 400, "karma": None}).json()

    same = edit(publisher, first, poster, reddit_username="ANN_LEE").json()
    assert (same["reddit_username"], same["account"]) == ("ANN_LEE", poster["account"])
    other = edit(publisher, first, poster, reddit_username="ann_two").json()
    assert other["account"] is None


def test_the_list_is_paged_and_filtered(client_for, admin, first):
    ids = []
    for name in ("cy", "Ann", "bob"):
        client = client_for(first, Role.PUBLISHER)
        ids.append(add(client, first, name=name, reddit_username=f"{name}_1").json()["id"])
    admin.post(path(first, f"/{ids[0]}/deactivate"))

    def names(**params):
        body = admin.get(path(first), params=params).json()
        return [item["name"] for item in body["items"]], body["total"]

    assert names() == (["Ann", "bob", "cy"], 3)
    assert names(limit=1, offset=1) == (["bob"], 3)
    assert names(active=False) == (["cy"], 1)
    assert admin.get(path(first), params={"limit": 101}).status_code == 422


# Who may post


def test_the_identity_to_post_as(session_for, session, publisher, first):
    before = identity_for(session_for, session, publisher, first)
    poster = add(publisher, first, account={"age_days": 10, "karma": 20}).json()

    assert isinstance(before, CannotPost) and before.reason == "no_identity"
    assert identity_for(session_for, session, publisher, first) == PostingIdentity(
        poster_id=uuid.UUID(poster["id"]),
        name="Ann Lee",
        reddit_username="ann_lee",
        disclosure=DISCLOSURE,
        account=PublisherAccount(age_days=10, karma=20, entered_on=datetime.now(UTC).date()),
    )


def test_only_a_manager_can_activate_again(session_for, session, publisher, admin, first):
    poster = add(publisher, first).json()
    off, on = (path(first, f"/{poster['id']}/{end}") for end in ("deactivate", "activate"))

    assert publisher.post(off).json()["problem"]["reason"] == "deactivated"
    assert identity_for(session_for, session, publisher, first).reason == "deactivated"
    assert outcome(publisher.post(on)) == (403, "not_allowed")
    assert admin.post(on).json()["problem"] is None
    assert isinstance(identity_for(session_for, session, publisher, first), PostingIdentity)


def test_losing_the_publisher_role_stops_posting(session_for, session, publisher, admin, first):
    add(publisher, first)
    session.execute(
        update(OrganizationMember)
        .where(OrganizationMember.user_id == publisher.user_id)
        .values(roles=["analyst"])
    )
    session.commit()

    assert identity_for(session_for, session, publisher, first).reason == "not_a_publisher"
    [item] = admin.get(path(first)).json()["items"]
    assert item["problem"]["reason"] == "not_a_publisher"


def test_a_renamed_company_needs_a_new_disclosure(session_for, session, publisher, first):
    add(publisher, first)
    first.name = "Renamed"
    session.commit()

    found = identity_for(session_for, session, publisher, first)

    assert found.reason == "disclosure_needs_update"
    assert "Renamed" in found.message


def test_a_removed_member_keeps_their_name_but_cannot_post(
    client_for, session, publisher, admin, first
):
    poster = add(publisher, first).json()
    member = session.scalar(
        select(OrganizationMember.id).where(OrganizationMember.user_id == publisher.user_id)
    )
    session.rollback()
    address = f"/api/v1/organizations/{first.id}/members/{member}"
    assert admin.delete(address).status_code == 204

    assert publisher.get(path(first)).status_code == 404
    [item] = admin.get(path(first)).json()["items"]
    assert (item["name"], item["problem"]["reason"]) == ("Ann Lee", "not_a_member")
    # Nobody else can take over the account.
    other = client_for(first, Role.PUBLISHER)
    assert outcome(add(other, first)) == (409, "username_taken")
    # The row even outlives the person's login.
    session.execute(delete(User).where(User.id == publisher.user_id))
    session.commit()
    [item] = admin.get(path(first)).json()["items"]
    assert (item["id"], item["user_id"]) == (poster["id"], None)
    assert item["problem"]["reason"] == "not_a_member"


def test_changes_are_recorded_without_personal_details(session, publisher, admin, first):
    poster = add(publisher, first).json()
    edit(publisher, first, poster, reddit_username="ann_two", disclosure="I work at First.")
    edit(publisher, first, poster, reddit_username="ann_two")  # Nothing changes.
    for action in ("deactivate", "deactivate", "activate"):
        admin.post(path(first, f"/{poster['id']}/{action}"))

    entries = session.scalars(select(AuditLog).order_by(AuditLog.number)).all()

    whose = {"user_id": str(publisher.user_id)}
    assert [(entry.action, entry.details) for entry in entries] == [
        ("poster_added", whose),
        ("poster_changed", whose | {"fields": ["reddit_username", "disclosure"]}),
        ("poster_deactivated", whose),
        ("poster_activated", whose),
    ]
    assert {str(entry.target_id) for entry in entries} == {poster["id"]}
