"""Reading and changing how much each part of a score counts."""

import uuid
from typing import Annotated, Self

from fastapi import Request
from pydantic import BaseModel, Field, model_validator

from reach_copilot.audit.actions import Action, ScoringWeightsChanged, Target, TargetType
from reach_copilot.audit.record import record
from reach_copilot.errors import ApiError
from reach_copilot.organizations.access import Access, allow, organization_router
from reach_copilot.organizations.permissions import Permission
from reach_copilot.scoring.jobs import recalculate_scores
from reach_copilot.scoring.rules import Dimension, ScoringWeights
from reach_copilot.scoring.service import current_weights, save_weights
from reach_copilot.threads.service import lock_threads

router = organization_router("/scoring-weights", tags=["scoring"])

CanView = Annotated[Access, allow(Permission.VIEW_WORK)]
CanChange = Annotated[Access, allow(Permission.MANAGE_SETTINGS)]

MAX_WEIGHT = 100


class NewWeights(ScoringWeights):
    """Whole numbers from 0 to 100, not all zero. A weight left out gets its default."""

    # The version these changes were based on, 0 while the defaults are in use.
    version: Annotated[int, Field(ge=0)]

    @model_validator(mode="after")
    def limit_weights(self) -> Self:
        if any(self.for_dimension(dimension) > MAX_WEIGHT for dimension in Dimension):
            raise ValueError(f"A weight can be at most {MAX_WEIGHT}")
        return self


class WeightsView(BaseModel):
    weights: ScoringWeights
    version: int
    defaults: ScoringWeights = ScoringWeights()


class ChangedWeights(WeightsView):
    # Follow this job run to know when every total is up to date. None if nothing changed.
    job_run_id: uuid.UUID | None


@router.get("")
def read_weights(access: CanView) -> WeightsView:
    weights, version = current_weights(access.session)
    return WeightsView(weights=weights, version=version)


@router.put("")
def change_weights(body: NewWeights, access: CanChange, request: Request) -> ChangedWeights:
    """Save the weights and calculate every total again in the background, without the AI."""
    # Also makes sure that no score is being saved with the old weights right now.
    lock_threads(access.session)
    old, version = current_weights(access.session)
    if body.version != version:
        raise ApiError(
            409,
            "weights_changed",
            "Someone else changed the weights. Load the latest version and try again.",
        )
    new = ScoringWeights.model_validate(body.model_dump(exclude={"version"}))
    if new == old:
        return ChangedWeights(weights=old, version=version, job_run_id=None)
    save_weights(access.session, new)
    record(
        access,
        Action.SCORING_WEIGHTS_CHANGED,
        Target(TargetType.ORGANIZATION, access.organization_id),
        ScoringWeightsChanged(old=old, new=new),
    )
    # Commits the change together with the new run.
    job_run = recalculate_scores.start(request.app.state.broker, access.session, access.user.id)
    return ChangedWeights(weights=new, version=version + 1, job_run_id=job_run.id)
