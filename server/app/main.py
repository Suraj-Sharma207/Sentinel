"""FastAPI application entrypoint."""

import logging
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import SQLAlchemyError

from app.api import check, health, lists, models, reports, verdicts
from app.config import Settings, get_settings
from app.db.models import Base
from app.db.seed import seed_database
from app.db.session import build_engine, create_session_factory, ensure_performance_indexes
from app.logging_config import configure_logging
from app.ml.predictor import PhishingPredictor
from app.services.verdict_service import clear_list_cache

logger = logging.getLogger(__name__)


def _load_predictor(settings: Settings) -> PhishingPredictor | None:
    model_path = settings.resolved_model_path
    if not model_path.exists():
        logger.warning(
            "Model artifact not found at %s; /api/check will return 503 for uncached URLs.",
            model_path,
        )
        return None
    predictor = PhishingPredictor.from_joblib(
        model_path,
        threshold=settings.phishing_threshold,
    )
    logger.info("Loaded ML model %s from %s", predictor.version, model_path)
    return predictor


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    settings: Settings = getattr(app.state, "settings", None) or get_settings()
    predictor = _load_predictor(settings)
    app.state.predictor = predictor

    clear_list_cache()
    engine = None
    app.state.session_factory = None
    try:
        engine = build_engine(settings.sqlalchemy_database_url)
        Base.metadata.create_all(bind=engine)
        ensure_performance_indexes(engine)
        session_factory = create_session_factory(engine)
        with session_factory() as session:
            seed_database(
                session,
                settings,
                loaded_version=predictor.version if predictor is not None else None,
            )
        app.state.engine = engine
        app.state.session_factory = session_factory
        logger.info("Database tables verified and seeded successfully")
    except SQLAlchemyError:
        logger.exception("Database initialization failed; db_connected will report false")
        if engine is not None:
            engine.dispose()
            engine = None

    yield

    clear_list_cache()
    app.state.predictor = None
    app.state.session_factory = None
    if engine is not None:
        engine.dispose()


def create_app(settings: Settings | None = None) -> FastAPI:
    """Construct and configure the FastAPI application."""
    resolved_settings = settings or get_settings()
    configure_logging(resolved_settings.log_level)

    app = FastAPI(
        title=resolved_settings.app_name,
        version="0.3.0",
        description="Sentinel self-hosted phishing link protection API with overrides, caching, reports, and SHAP explanations.",
        lifespan=lifespan,
    )
    app.state.settings = resolved_settings

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.cors_origin_list,
        allow_origin_regex=r"^chrome-extension://.*$",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-API-Key", "X-Client-ID", "X-Request-ID"],
    )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error."},
        )

    @app.middleware("http")
    async def structured_request_logging(request: Request, call_next):
        request_id = request.headers.get("X-Request-ID") or str(uuid.uuid4())
        start = time.perf_counter()
        response = await call_next(request)
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        response.headers["X-Request-ID"] = request_id
        logger.info(
            "HTTP request completed",
            extra={
                "request_id": request_id,
                "method": request.method,
                "path": request.url.path,
                "status_code": response.status_code,
                "duration_ms": duration_ms,
            },
        )
        return response

    app.include_router(health.router)
    app.include_router(check.router)
    app.include_router(lists.router)
    app.include_router(verdicts.router)
    app.include_router(reports.router)
    app.include_router(models.router)
    return app


app = create_app()
