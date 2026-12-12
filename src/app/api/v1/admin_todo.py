"""`GET /api/v1/admin/to-do` (ADR-057): the counts behind the admin's "To do" page. Counts
only, no personal data, so the read is not audited; each list it links to is."""

from dataclasses import asdict
from datetime import UTC, datetime

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import get_session
from app.engagement.public import count_new_contact_messages, count_new_custom_requests
from app.identity.public import AdminBoundaryRoute
from app.ordering.public import count_orders_to_start, count_stl_awaiting_delivery
from app.payments.public import count_awaiting_confirmation
from app.platform.public import read_email_usage

admin_router = APIRouter(prefix="/to-do", tags=["admin"], route_class=AdminBoundaryRoute)


class EmailUsageRead(BaseModel):
    """ADR-058: sent counts per UTC month and day, against the two settings."""

    sent_this_month: int = Field(ge=0)
    monthly_limit: int = Field(description="Setting `email_monthly_limit`.")
    sent_today: int = Field(ge=0)
    daily_limit: int = Field(description="Setting `email_daily_limit`.")


class AdminToDo(BaseModel):
    payments_to_confirm: int = Field(
        description="`GET /admin/payments?awaiting_confirmation=true`."
    )
    digital_files_to_email: int = Field(description="`GET /admin/stl-deliveries`.")
    orders_to_start: int = Field(description="`GET /admin/orders?to_start=true`.")
    new_contact_messages: int = Field(description="`GET /admin/contact-messages?status=new`.")
    new_custom_requests: int = Field(description="`GET /admin/custom-requests?status=new`.")
    emails: EmailUsageRead = Field(description="Emails sent, for the usage tile (ADR-058).")


@admin_router.get(
    "",
    response_model=AdminToDo,
    summary="What needs the administrator: one count per work list",
    responses={
        401: {"description": "No session, or MFA not completed."},
        404: {"description": "Caller is not an administrator."},
    },
)
async def admin_to_do(session: AsyncSession = Depends(get_session)) -> AdminToDo:
    return AdminToDo(
        payments_to_confirm=await count_awaiting_confirmation(session),
        digital_files_to_email=await count_stl_awaiting_delivery(session),
        orders_to_start=await count_orders_to_start(session),
        new_contact_messages=await count_new_contact_messages(session),
        new_custom_requests=await count_new_custom_requests(session),
        emails=EmailUsageRead(**asdict(await read_email_usage(session, datetime.now(UTC)))),
    )
