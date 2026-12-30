import pytest

from reach_copilot.models import Role

REPLY = "threads/00000000-0000-0000-0000-000000000000/reply"


# Each of these pays an outside service, so an organization can only send so many an hour.
@pytest.mark.parametrize(
    ("path", "count"),
    [
        ("profile-suggestion", 20),
        ("policies/startups/proposals", 60),
        ("visibility/questions/suggest", 20),
        ("visibility/runs", 10),
        ("discovery/scans/fresh", 10),
        ("knowledge/sources/text", 200),
        ("knowledge/sources/search", 120),
        (f"{REPLY}/prepare", 30),
        (f"{REPLY}/drafts", 200),
        (f"{REPLY}/drafts/00000000-0000-0000-0000-000000000000/rewrite", 100),
    ],
)
def test_requests_that_cost_money_are_limited_per_organization(
    client_for, organizations, path, count
):
    first, second = (
        f"/api/v1/organizations/{organization.id}/{path}" for organization in organizations
    )
    client = client_for(organizations[0], Role.OWNER)

    # Refused bodies count too, so this needs no real work.
    answers = [client.post(first, json={}).status_code for _ in range(count + 1)]

    assert 429 not in answers[:-1]
    assert answers[-1] == 429
    # Someone else's organization is not affected.
    assert client_for(organizations[1], Role.OWNER).post(second, json={}).status_code != 429
