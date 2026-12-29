import csv
import uuid
from datetime import UTC, datetime, timedelta

import pytest
import test_publishing as publishing
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError

from reach_copilot.audit.models import AuditLog
from reach_copilot.models import Organization, Role
from reach_copilot.replies.published_models import PublishedReply
from reach_copilot.results.csv_file import MAX_LINES, TEMPLATE
from reach_copilot.results.models import (
    Evidence,
    Label,
    Metric,
    ReplyResult,
    Source,
    allowed_evidence,
)
from reach_copilot.results.totals import GroupBy, ResultSum, Total, sum_results, uncredited_leads
from reach_copilot.threads.models import Thread, ThreadFinding

ai, first, owner = publishing.ai, publishing.first, publishing.owner
add_policy, add_thread = publishing.add_policy, publishing.add_thread
earlier = publishing.earlier

TODAY = datetime.now(UTC).date()
DAY = timedelta(days=1)


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}/results{rest}"


@pytest.fixture
def reply(owner, earlier, session):
    row = earlier(ago=10 * DAY, thread_external_id="1abc", community="saas")
    session.commit()
    return row


def fields(reply, **changes):
    values = {
        "metric": "visits",
        "published_reply_id": str(reply.id) if reply else None,
        "happened_on": str(TODAY),
        "amount": 12,
        "evidence": "tagged_link",
    }
    return values | changes


def file(*lines, header="date,type,amount,reply,evidence"):
    return "\n".join([header, *lines]).encode()


def upload(client, organization, data, **query):
    step = "/import" if query else "/import/preview"
    headers = {"Content-Type": "application/octet-stream"}
    return client.post(path(organization, step), content=data, params=query, headers=headers)


def preview(client, organization, data):
    response = upload(client, organization, data)
    assert response.status_code == 200, response.text
    return response.json()


def add_file(client, organization, data):
    shown = preview(client, organization, data)["preview"]
    response = upload(client, organization, data, preview=shown)
    assert response.status_code == 200, response.text
    return response.json()


def error(response):
    return response.status_code, response.json()["error"]["code"]


def count(session):
    return session.scalar(select(func.count(ReplyResult.id)))


# By hand


def test_add_correct_and_remove_with_an_entry_for_each(owner, first, reply, session):
    added = owner.post(path(first), json=fields(reply))
    assert added.status_code == 201, added.text
    result = added.json()
    assert (result["source"], result["label"]) == ("by_hand", "measured")

    change = fields(reply, amount=9, evidence="estimate")
    corrected = owner.put(path(first, f"/{result['id']}"), json=change)
    assert corrected.status_code == 200, corrected.text
    assert (corrected.json()["amount"], corrected.json()["label"]) == (9, "estimated")
    # Saving it unchanged leaves no entry.
    assert owner.put(path(first, f"/{result['id']}"), json=change).status_code == 200

    page = owner.get(path(first), params={"published_reply_id": str(reply.id)}).json()
    assert page["totals"] == [{"metric": "visits", "label": "estimated", "amount": 9}]
    assert (page["total"], page["campaign"]) == (1, "reddit-1abc")
    assert page["items"] == [corrected.json()]

    assert owner.delete(path(first, f"/{result['id']}")).status_code == 204
    assert error(owner.delete(path(first, f"/{result['id']}"))) == (404, "not_found")
    assert count(session) == 0

    entries = session.execute(
        select(AuditLog.action, AuditLog.details)
        .where(AuditLog.action.startswith("result"))
        .order_by(AuditLog.number)
    ).all()
    old, new = fields(reply), change
    assert [tuple(entry) for entry in entries] == [
        ("result_added", old),
        ("result_corrected", {"old": old, "new": new}),
        ("result_removed", new),
    ]


def test_a_lead_is_never_credited_without_evidence(owner, first, reply, session):
    lead = {"metric": "leads", "amount": 1}
    for refused in (
        fields(reply, **lead, evidence="estimate"),
        fields(reply, **lead, evidence="own_records"),
        fields(None, **lead, evidence="told_us"),
        fields(reply, evidence="told_us"),
    ):
        assert error(owner.post(path(first), json=refused)) == (422, "invalid_evidence")
    assert error(owner.post(path(first), json=fields(None))) == (422, "reply_needed")

    assert owner.post(path(first), json=fields(None, **lead, evidence="own_records")).is_success
    credited = owner.post(path(first), json=fields(reply, **lead, evidence="told_us"))
    assert credited.json()["label"] == "attributed"
    page = owner.get(path(first)).json()
    assert page["campaign"] is None
    assert page["totals"] == [{"metric": "leads", "label": "measured", "amount": 1}]


def test_the_database_agrees_about_evidence(reply, first, session):
    """Every combination, so that the constraint and `allowed_evidence` cannot drift apart."""
    for metric in Metric:
        for reply_id in (reply.id, None):
            allowed = allowed_evidence(metric, credited=reply_id is not None)
            for evidence in Evidence:
                row = ReplyResult(
                    organization_id=first.id,
                    metric=metric,
                    published_reply_id=reply_id,
                    happened_on=TODAY,
                    amount=1,
                    source=Source.BY_HAND,
                    evidence=evidence,
                )
                session.add(row)
                if evidence in allowed:
                    session.flush()
                else:
                    with pytest.raises(IntegrityError, match="valid_evidence"):
                        session.flush()
                session.rollback()


def test_wrong_numbers_and_days(owner, first, reply):
    for changes, code in (
        ({"amount": 1_000_001}, "invalid_amount"),
        ({"happened_on": str(TODAY + 2 * DAY)}, "invalid_day"),
        ({"happened_on": str(TODAY - 12 * DAY)}, "invalid_day"),
    ):
        assert error(owner.post(path(first), json=fields(reply, **changes))) == (422, code)
    assert owner.post(path(first), json=fields(reply, amount=0)).status_code == 422
    # There is nowhere to put a person.
    extra = fields(reply) | {"email": "lead@example.com"}
    assert owner.post(path(first), json=extra).status_code == 422
    assert error(
        owner.post(path(first), json=fields(None, published_reply_id=str(uuid.uuid4())))
    ) == (
        404,
        "not_found",
    )


def test_one_number_for_a_day_and_evidence(owner, first, reply):
    for one in (fields(reply), fields(None, metric="leads", evidence="own_records")):
        assert owner.post(path(first), json=one).status_code == 201
        again = owner.post(path(first), json=one | {"amount": 5})
        assert error(again) == (409, "already_recorded")
    other = owner.post(path(first), json=fields(reply, happened_on=str(TODAY - DAY))).json()
    moved = owner.put(path(first, f"/{other['id']}"), json=fields(reply))
    assert error(moved) == (409, "already_recorded")


# From a file


def test_a_file_is_shown_then_added_once(owner, first, reply, session):
    data = file(
        f"{TODAY},visits,12,reddit-1abc,tagged link",
        f"{TODAY},Leads,1,https://old.reddit.com/r/saas/comments/1abc/x/KX1/?a=b,told_us",
        f"{TODAY},leads,3,,",
        "",
        f"{TODAY},visits,4,reddit-1abc,referrer",
        "tomorrow,visits,4,reddit-1abc,referrer",
    )
    shown = preview(owner, first, data)
    assert [
        (one["line"], one["metric"], one["amount"], one["label"], one["published_reply_id"])
        for one in shown["to_add"]
    ] == [
        (2, "visits", 12, "measured", str(reply.id)),
        (3, "leads", 1, "attributed", str(reply.id)),
        (4, "leads", 3, "measured", None),
        (6, "visits", 4, "attributed", str(reply.id)),
    ]
    assert [problem["line"] for problem in shown["problems"]] == [7]
    assert count(session) == 0

    assert add_file(owner, first, data) == {"added": 4, "already_recorded": 0, "left_out": 1}
    sources = session.scalars(select(ReplyResult.source).order_by(ReplyResult.amount)).all()
    assert sources == ["import", "import", "import", "tagged_link"]
    entry = session.scalars(select(AuditLog).where(AuditLog.action == "results_imported")).one()
    assert entry.details == {"lines": 4, "visits": 16, "leads": 4}

    assert add_file(owner, first, data) == {"added": 0, "already_recorded": 4, "left_out": 1}
    assert count(session) == 4
    assert session.scalar(select(func.count()).where(AuditLog.action == "results_imported")) == 1


def test_what_is_added_is_what_was_shown(owner, first, reply, session):
    data = file(f"{TODAY},visits,12,reddit-1abc,", f"{TODAY},leads,2,,")
    shown = preview(owner, first, data)["preview"]
    owner.post(path(first), json=fields(reply))
    assert error(upload(owner, first, data, preview=shown)) == (409, "import_changed")
    other = file(f"{TODAY},leads,999,,")
    assert error(upload(owner, first, other, preview=shown)) == (409, "import_changed")
    assert count(session) == 1


def test_every_wrong_line_gets_a_reason_without_its_text(owner, first, reply):
    owner.post(path(first), json=fields(reply, happened_on=str(TODAY - DAY)))
    wrong = {
        "31.12.2026,visits,1,reddit-1abc,": "year-month-day",
        f"{TODAY},clicks,1,reddit-1abc,": "visits or leads",
        f"{TODAY},visits,1.5,reddit-1abc,": "whole number",
        f"{TODAY},visits,-1,reddit-1abc,": "whole number",
        f"{TODAY},visits,0,reddit-1abc,": "from 1 to",
        f"{TODAY},visits,1,,estimate": "Visits need the reply",
        f"{TODAY},leads,1,secret@example.com,told us": "link of your comment",
        f"{TODAY},leads,1,reddit-other,told us": "No published reply",
        f"{TODAY},leads,1,https://www.reddit.com/r/saas/comments/1abc/x/kx9/,told us": "No publi",
        f"{TODAY},leads,1,https://www.reddit.com/r/saas/comments/1abc/x/kx1/,": "how you know",
        f"{TODAY},leads,1,reddit-1abc,estimate": "only when",
        f"{TODAY},leads,1,reddit-1abc,a hunch": "one of",
        f"{TODAY},leads,1,reddit-1abc,told us,secret@example.com": "more cells",
        f"{TODAY + 5 * DAY},leads,1,,": "future",
        f"{TODAY - DAY},visits,13,reddit-1abc,": "12 is already recorded",
    }

    shown = preview(owner, first, file(*wrong))
    assert [problem["line"] for problem in shown["problems"]] == list(range(2, len(wrong) + 2))
    for problem, reason in zip(shown["problems"], wrong.values(), strict=True):
        assert reason in problem["message"]
    assert shown["to_add"] == []
    assert "secret" not in str(shown)


def test_a_repeated_line_is_not_added_twice(owner, first, reply):
    line = f"{TODAY},visits,12,reddit-1abc,"
    shown = preview(owner, first, file(line, line))
    assert len(shown["to_add"]) == 1
    assert "Line 2 already" in shown["problems"][0]["message"]


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "cp1252"])
@pytest.mark.parametrize("separator", [",", ";", "\t"])
def test_common_encodings_and_separators(owner, first, reply, encoding, separator):
    rows = (
        ["Date", "Type", "Amount", "Reply", "Evidence", "Näme"],
        [str(TODAY).replace("-", "/"), "visits", "12", "reddit-1abc", "Tagged-Link", '"Zoë; x, y"'],
    )
    text = "\r\n".join(separator.join(row) for row in rows)
    for prefix in ("", f"sep={separator}\r\n"):
        shown = preview(owner, first, (prefix + text).encode(encoding))
        assert [one["amount"] for one in shown["to_add"]] == [12]
        assert shown["ignored_columns"] == ["näme"]
        assert "Zo" not in str(shown)


def test_nothing_of_a_person_or_a_formula_is_saved(owner, first, reply, session):
    header = "name,email,date,type,amount,reply,evidence,note"
    line = f"=HYPERLINK(1),ann@example.com,{TODAY},leads,1,reddit-1abc,told us,=1+1"
    data = file(line, header=header)
    assert preview(owner, first, data)["ignored_columns"] == ["name", "email", "note"]
    assert add_file(owner, first, data)["added"] == 1
    row = session.scalars(select(ReplyResult)).one()
    saved = {column.key: getattr(row, column.key) for column in ReplyResult.__table__.columns}
    entry = session.scalars(select(AuditLog).where(AuditLog.action == "results_imported")).one()
    for text in ("ann@", "HYPERLINK", "=1"):
        assert text not in f"{saved} {entry.details}"


def test_files_that_cannot_be_read(owner, first):
    for data, words in (
        (b"", "empty"),
        (b"2026-12-20,visits,3", "must name the columns"),
        (b"date,type,amount,date\n", "twice"),
        (b"PK\x03\x04\0\0", "not a CSV file"),
        (file('2026-12-20,"visits,3'), "quotation marks"),
        (file(*["x"] * (MAX_LINES + 1)), "more than 2,000 lines"),
    ):
        response = upload(owner, first, data)
        assert error(response) == (422, "unreadable_file"), data[:40]
        assert words in response.json()["error"]["message"]
    assert upload(owner, first, b"x" * 1_100_000).status_code == 413


def test_the_template_is_readable_but_adds_nothing(owner, first):
    response = owner.get(path(first, "/import/template"))
    assert response.text == TEMPLATE
    assert "attachment" in response.headers["content-disposition"]
    assert len(list(csv.reader(TEMPLATE.splitlines()))) == 3
    shown = preview(owner, first, TEMPLATE.encode())
    assert (shown["to_add"], len(shown["problems"])) == ([], 2)


# Tagged links


@pytest.fixture
def link_path(first, add_thread, session):
    session.execute(
        update(Organization)
        .where(Organization.id == first.id)
        .values(website_url="https://www.acme.example/")
    )
    session.commit()
    return f"/api/v1/organizations/{first.id}/threads/{add_thread(first)}/tagged-link"


ALLOWED = {"value": "allowed", "quotes": ["Self-promotion is fine if you say that you built it."]}


def test_a_tagged_link_names_the_reply_that_will_be_posted(
    owner, first, add_policy, link_path, session
):
    add_policy(first, links=ALLOWED)
    thread = session.scalars(select(Thread)).one()
    offer = owner.get(link_path).json()
    assert (offer["allowed"], offer["website"]) == (True, "acme.example")
    assert offer["campaign"] == f"reddit-{thread.external_id}"
    tags = f"utm_source=reddit&utm_medium=social&utm_campaign={offer['campaign']}"
    for page, expected in (
        ("acme.example/pricing", f"https://acme.example/pricing?{tags}"),
        (
            "https://docs.acme.example/a?x=1&utm_source=old&UTM_Term=me#top",
            f"https://docs.acme.example/a?x=1&{tags}#top",
        ),
    ):
        response = owner.post(link_path, json={"page_url": page})
        assert response.json() == {"url": expected}
    for page in (
        "https://other.example/",
        "https://notacme.example/",
        "https://acme.example.evil.example/",
        "https://me:pw@acme.example/",
        "javascript:alert(1)",
        "https://www.reddit.com/r/saas",
    ):
        response = owner.post(link_path, json={"page_url": page})
        assert error(response) == (422, "invalid_page"), page


def test_no_link_without_a_confirmed_policy_that_allows_it(owner, first, add_policy, link_path):
    def refused():
        offer = owner.get(link_path).json()
        response = owner.post(link_path, json={"page_url": "https://acme.example/"})
        return offer["allowed"] is False and error(response) == (409, "link_not_allowed")

    assert refused()  # no policy yet
    for value in ("banned", "unclear"):
        add_policy(first, links={"value": value, "quotes": ALLOWED["quotes"]})
        assert refused()
    add_policy(first, links=ALLOWED, outcome="help_only")
    assert refused()
    add_policy(first, links=ALLOWED)
    assert not refused()


# Sums for analytics


def test_sums_by_reply_community_search_and_publisher(earlier, first, session, session_for, owner):
    thread = Thread(
        organization_id=first.id,
        platform="reddit",
        external_id="2abc",
        url="https://www.reddit.com/comments/2abc/",
        first_seen_at=datetime.now(UTC),
        last_seen_at=datetime.now(UTC),
    )
    session.add(thread)
    session.flush()
    for feed, query in (("ranking", "inbox"), ("fresh", "inbox"), ("ranking", "best inbox")):
        session.add(
            ThreadFinding(
                organization_id=first.id,
                thread_id=thread.id,
                feed=feed,
                query=query,
                query_key=query,
                first_seen_at=datetime.now(UTC),
                last_checked_at=datetime.now(UTC),
            )
        )
    one = earlier(ago=9 * DAY, community="saas", thread_id=thread.id)
    two = earlier(ago=9 * DAY, community="startups")
    session.commit()
    for body in (
        fields(one, amount=10),
        fields(one, amount=5, happened_on=str(TODAY - 3 * DAY)),
        fields(one, amount=7, evidence="estimate"),
        fields(two, amount=1, metric="leads", evidence="told_us"),
        fields(None, amount=4, metric="leads", evidence="own_records"),
    ):
        assert owner.post(path(first), json=body).status_code == 201

    scoped = session_for(first)
    visits, leads = Metric.VISITS, Metric.LEADS
    of_one = [(visits, Label.MEASURED, 15), (visits, Label.ESTIMATED, 7)]
    of_two = [(leads, Label.ATTRIBUTED, 1)]
    for by, keys_of_one, key_of_two in (
        (GroupBy.REPLY, [one.id], two.id),
        (GroupBy.COMMUNITY, ["saas"], "startups"),
        (GroupBy.KEYWORD, ["inbox", "best inbox"], None),
    ):
        assert set(sum_results(scoped, by)) == {
            *(ResultSum(key, *rest) for key in keys_of_one for rest in of_one),
            *(ResultSum(key_of_two, *rest) for rest in of_two),
        }
    assert set(sum_results(scoped, GroupBy.PUBLISHER)) == {
        ResultSum(one.poster_id, *rest) for rest in of_one + of_two
    }
    recent = sum_results(scoped, GroupBy.REPLY, TODAY - DAY, TODAY)
    assert ResultSum(one.id, visits, Label.MEASURED, 10) in recent
    assert uncredited_leads(scoped) == [Total(leads, Label.MEASURED, 4)]
    assert uncredited_leads(scoped, last_day=TODAY - DAY) == []


# Who may do what


@pytest.mark.parametrize("role", list(Role))
def test_roles(client_for, first, reply, add_policy, link_path, role):
    add_policy(first, links=ALLOWED)
    client = client_for(first, role)
    records = role in (Role.OWNER, Role.PUBLISHER)
    writes = role in (Role.OWNER, Role.REVIEWER)
    assert client.get(path(first)).status_code == 200
    added = client.post(path(first), json=fields(reply))
    assert added.status_code == (201 if records else 403)
    target = path(first, f"/{added.json()['id'] if records else uuid.uuid4()}")
    assert client.put(target, json=fields(reply, amount=2)).status_code == (200 if records else 403)
    assert client.delete(target).status_code == (204 if records else 403)
    assert client.get(path(first, "/import/template")).status_code == (200 if records else 403)
    data = file(f"{TODAY},leads,1,,")
    assert upload(client, first, data).status_code == (200 if records else 403)
    if not records:
        assert upload(client, first, data, preview="x").status_code == 403
    assert client.get(link_path).status_code == (200 if writes else 403)
    link = client.post(link_path, json={"page_url": "https://acme.example/"})
    assert link.status_code == (200 if writes else 403)


def test_another_organization_reaches_nothing(
    organizations, client_for, owner, first, reply, session, session_for, link_path
):
    result = owner.post(path(first), json=fields(reply)).json()
    _, second = organizations
    outsider = client_for(second, Role.OWNER)
    for organization in (first, second):
        own = path(organization, f"/{result['id']}")
        query = {"published_reply_id": str(reply.id)}
        assert outsider.get(path(organization), params=query).status_code == 404
        assert outsider.post(path(organization), json=fields(reply)).status_code == 404
        assert outsider.put(own, json=fields(None)).status_code == 404
        assert outsider.delete(own).status_code == 404
    assert upload(outsider, first, file()).status_code == 404
    for place in (link_path, link_path.replace(str(first.id), str(second.id))):
        assert outsider.get(place).status_code == 404
        assert outsider.post(place, json={"page_url": "https://a.example"}).status_code == 404

    # Their file cannot name our reply, and their own numbers do not mix with ours.
    data = file(f"{TODAY},visits,12,reddit-1abc,", f"{TODAY},leads,2,,")
    shown = preview(outsider, second, data)
    assert ([one["line"] for one in shown["to_add"]], shown["problems"][0]["line"]) == ([3], 2)
    assert add_file(outsider, second, data)["added"] == 1
    assert sum_results(session_for(second), GroupBy.REPLY) == []
    assert uncredited_leads(session_for(first)) == []

    row = ReplyResult(
        organization_id=second.id,
        metric="visits",
        published_reply_id=reply.id,
        happened_on=TODAY,
        amount=1,
        source="by_hand",
        evidence="tagged_link",
    )
    session.add(row)
    with pytest.raises(IntegrityError, match="fk_reply_results"):
        session.flush()
    session.rollback()

    session.execute(delete(Organization).where(Organization.id == first.id))
    session.commit()
    assert session.scalars(select(ReplyResult.organization_id)).all() == [second.id]
    assert session.scalar(select(func.count(PublishedReply.id))) == 0
