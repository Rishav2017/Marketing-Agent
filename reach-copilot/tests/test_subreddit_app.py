import json
import uuid
from pathlib import Path

import pytest
from sqlalchemy import select

from reach_copilot.audit.models import AuditLog
from reach_copilot.models import Role
from reach_copilot.subreddit_app.answers import clean_answer
from reach_copilot.subreddit_app.models import SubredditFaq

# The app's own tests read the same file, so both sides agree on the format.
EXAMPLE = Path(__file__).parent.parent / "subreddit-app/test/answers.example.json"
EXPORTED = {
    "question": "How do I export my invoices?",
    "phrasings": ["Where can I download old invoices?"],
    "answer": "Open Billing and choose Export.\n\nYou get one file for each month.",
}
PASSWORD = {
    "question": "How do I reset my password?",
    "answer": "Choose Forgot password on the sign-in page.",
}
ON = {"enabled": True, "subreddit": "r/AcmeHelp", "we_moderate_it": True}


@pytest.fixture
def first(organizations):
    return organizations[0]


@pytest.fixture
def admin(client_for, first):
    return client_for(first, Role.ADMIN)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/subreddit-app{rest}"


def add(client, organization, **changes):
    response = client.post(path(organization, "/faqs"), json=EXPORTED | changes)
    assert response.status_code == 201, response.text
    return response.json()


def approve(client, organization, faq):
    return client.post(
        path(organization, f"/faqs/{faq['id']}/approve"), json={"version": faq["version"]}
    )


def outcome(response):
    return response.status_code, response.json()["error"]["code"]


def test_the_module_is_off_until_someone_confirms_they_moderate_the_subreddit(admin, first):
    assert admin.get(path(first)).json() == {
        "enabled": False,
        "subreddit": None,
        "operator": "First",
        "faqs": 0,
        "approved_faqs": 0,
        "exported_at": None,
        "changed_since_export": False,
    }
    for body in (
        {"enabled": True},
        {"enabled": True, "subreddit": "acmehelp"},
        ON | {"subreddit": "r/all"},
    ):
        assert admin.put(path(first), json=body).status_code == 422
    assert admin.get(path(first)).json()["enabled"] is False

    turned_on = admin.put(path(first), json=ON).json()
    assert (turned_on["enabled"], turned_on["subreddit"]) == (True, "acmehelp")
    turned_off = admin.put(path(first), json={"enabled": False, "subreddit": "acmehelp"}).json()
    assert (turned_off["enabled"], turned_off["subreddit"]) == (False, "acmehelp")


def test_only_approved_words_are_exported(admin, first):
    assert outcome(admin.post(path(first, "/export"))) == (409, "module_off")
    admin.put(path(first), json=ON)
    faq = add(admin, first)
    assert faq["approved_at"] is None
    assert outcome(admin.post(path(first, "/export"))) == (409, "nothing_approved")

    assert approve(admin, first, faq).json()["approved_at"]
    exported = json.loads(admin.post(path(first, "/export")).json()["text"])
    assert [item["answer"] for item in exported["faqs"]] == [EXPORTED["answer"]]

    # Changed words need a new approval, by someone who has seen them.
    edit = EXPORTED | {"answer": "Other words.", "version": 1}
    changed = admin.put(path(first, f"/faqs/{faq['id']}"), json=edit).json()
    assert (changed["version"], changed["approved_at"]) == (2, None)
    assert admin.get(path(first)).json()["changed_since_export"] is True
    assert outcome(approve(admin, first, faq)) == (409, "changed_meanwhile")
    assert outcome(admin.post(path(first, "/export"))) == (409, "nothing_approved")


def test_saving_the_same_words_keeps_the_approval(admin, first):
    faq = add(admin, first)
    approve(admin, first, faq)
    same = admin.put(path(first, f"/faqs/{faq['id']}"), json=EXPORTED | {"version": 1}).json()
    assert (same["version"], bool(same["approved_at"])) == (1, True)


def test_the_export_has_the_format_the_app_reads(admin, first, session):
    first.name = "Acme"
    session.commit()
    admin.put(path(first), json=ON)
    for texts in (EXPORTED, PASSWORD | {"phrasings": []}):
        approve(admin, first, add(admin, first, **texts))
    response = admin.post(path(first, "/export")).json()
    exported = json.loads(response["text"])
    expected = json.loads(EXAMPLE.read_text())

    assert response["faqs"] == 2
    for file in (exported, expected):
        assert file.pop("exported_at")
        for faq in file["faqs"]:
            assert uuid.UUID(faq.pop("id"))
    assert exported == expected
    assert admin.get(path(first)).json()["changed_since_export"] is False


@pytest.mark.parametrize(
    "text",
    [
        "See https://acme.com/help",
        "See acme.com",
        "Read [this](/r/acme)",
        "Ask u/ann_lee",
        "Ask /U/ann",
        "",
        "x" * 2001,
    ],
)
def test_answers_without_links_or_usernames(admin, first, text):
    response = admin.post(path(first, "/faqs"), json=EXPORTED | {"answer": text})
    assert response.status_code == 422
    assert response.json()["error"]["fields"][0]["field"] == "answer"


def test_ordinary_answers_are_kept_word_for_word():
    text = "Open Settings and/or Billing.\n\n1. Choose Export (Node.js users: see r/acmehelp)."
    assert clean_answer(text) == text


def test_repeated_questions(admin, first):
    faq = add(admin, first, phrasings=["Download?", "download?", EXPORTED["question"].upper()])
    assert faq["phrasings"] == ["Download?"]
    again = admin.post(
        path(first, "/faqs"), json=EXPORTED | {"question": "how do i EXPORT my invoices?"}
    )
    assert outcome(again) == (409, "already_exists")


def test_limits_and_pages(admin, first, session):
    session.add_all(
        SubredditFaq(
            organization_id=first.id, question=f"Q {i:02}", phrasings=[], answer="A", version=1
        )
        for i in range(50)
    )
    session.commit()
    assert outcome(admin.post(path(first, "/faqs"), json=EXPORTED)) == (409, "limit_reached")
    page = admin.get(path(first, "/faqs"), params={"limit": 2, "offset": 48}).json()
    assert (page["total"], [faq["question"] for faq in page["items"]]) == (50, ["Q 48", "Q 49"])


def test_the_audit_log_shows_who_approved_what(admin, first, session):
    admin.put(path(first), json=ON)
    admin.put(path(first), json=ON)
    faq = add(admin, first)
    approve(admin, first, faq)
    approve(admin, first, faq)
    admin.post(path(first, "/export"))
    assert admin.delete(path(first, f"/faqs/{faq['id']}")).status_code == 204

    entries = session.scalars(select(AuditLog).order_by(AuditLog.number)).all()
    assert [(entry.action, entry.details) for entry in entries] == [
        ("subreddit_app_changed", {"enabled": True, "subreddit": "acmehelp"}),
        ("subreddit_faq_approved", {"version": 1}),
        ("subreddit_answers_exported", {"subreddit": "acmehelp", "faqs": {faq["id"]: 1}}),
        ("subreddit_faq_removed", {"version": 1}),
    ]
    assert {entry.actor_user_id for entry in entries} == {admin.user_id}


def requests_for(organization, faq):
    texts = EXPORTED | {"version": 1}
    return [
        ("GET", path(organization), None),
        ("PUT", path(organization), ON),
        ("GET", path(organization, "/faqs"), None),
        ("POST", path(organization, "/faqs"), PASSWORD),
        ("PUT", path(organization, f"/faqs/{faq['id']}"), texts),
        ("POST", path(organization, f"/faqs/{faq['id']}/approve"), {"version": 1}),
        ("DELETE", path(organization, f"/faqs/{faq['id']}"), None),
        ("POST", path(organization, "/export"), None),
    ]


def test_only_owners_and_admins_may_use_it(client_for, admin, first):
    faq = add(admin, first)
    others = client_for(first, Role.RESEARCHER, Role.REVIEWER, Role.PUBLISHER, Role.ANALYST)
    for method, address, body in requests_for(first, faq):
        assert outcome(others.request(method, address, json=body)) == (403, "not_allowed")
    assert client_for(first, Role.OWNER).get(path(first)).status_code == 200


def test_another_organization_reaches_nothing(client_for, admin, first, organizations):
    faq = add(admin, first)
    outsider = client_for(organizations[1], Role.OWNER)
    for method, address, body in requests_for(first, faq):
        assert outsider.request(method, address, json=body).status_code == 404
    # Nor through its own address.
    own = organizations[1]
    assert outsider.get(path(own, "/faqs")).json() == {"items": [], "total": 0}
    for method, address, body in requests_for(own, faq)[4:7]:
        assert outcome(outsider.request(method, address, json=body)) == (404, "faq_not_found")
    add(outsider, own)
    [kept] = admin.get(path(first, "/faqs")).json()["items"]
    assert kept == faq
