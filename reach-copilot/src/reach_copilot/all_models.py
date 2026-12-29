"""Every table. Import this wherever all of them must be known, such as migrations.

Each area keeps its tables in its own models.py. Add a line here for each one.
"""

from reach_copilot import models as models
from reach_copilot.agents import models as agent_models  # noqa: F401
from reach_copilot.audit.models import AuditLog as AuditLog
from reach_copilot.db import Base as Base
from reach_copilot.discovery import fresh_models  # noqa: F401
from reach_copilot.discovery import models as discovery_models  # noqa: F401
from reach_copilot.jobs.models import JobRun as JobRun
from reach_copilot.knowledge import models as knowledge_models  # noqa: F401
from reach_copilot.notifications import models as notification_models  # noqa: F401
from reach_copilot.organization_data import models as organization_data_models  # noqa: F401
from reach_copilot.policies import models as policy_models  # noqa: F401
from reach_copilot.profile import models as profile_models  # noqa: F401
from reach_copilot.replies import (
    approval_models,  # noqa: F401
    published_models,  # noqa: F401
)
from reach_copilot.replies import models as reply_models  # noqa: F401
from reach_copilot.research import models as research_models  # noqa: F401
from reach_copilot.results import models as result_models  # noqa: F401
from reach_copilot.scoring import models as scoring_models  # noqa: F401
from reach_copilot.subreddit_app import models as subreddit_app_models  # noqa: F401
from reach_copilot.team import models as team_models  # noqa: F401
from reach_copilot.threads import models as thread_models  # noqa: F401
from reach_copilot.usage import models as usage_models  # noqa: F401
from reach_copilot.visibility import models as visibility_models  # noqa: F401
