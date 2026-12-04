"""Health check endpoint verifying model and database readiness."""

from fastapi import APIRouter, Request

from app.db.session import check_db_connection
from app.schemas.check import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health", response_model=HealthResponse)
def health_check(request: Request) -> HealthResponse:
    """Return service health, loaded model metadata, and DB connectivity."""
    predictor = getattr(request.app.state, "predictor", None)
    session_factory = getattr(request.app.state, "session_factory", None)

    db_connected = False
    if session_factory is not None:
        session = session_factory()
        try:
            db_connected = check_db_connection(session)
        finally:
            session.close()

    model_loaded = predictor is not None
    return HealthResponse(
        status="ok" if (model_loaded and db_connected) else "degraded",
        model_loaded=model_loaded,
        model_version=predictor.version if predictor is not None else None,
        db_connected=db_connected,
    )
