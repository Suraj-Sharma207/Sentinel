"""SQLAlchemy engine and session management with Neon DB and SQLite test support."""

import logging
from collections.abc import Generator

from fastapi import HTTPException, Request, status
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import QueuePool, StaticPool

logger = logging.getLogger(__name__)


def build_engine(database_url: str) -> Engine:
    """Create a SQLAlchemy Engine tuned for PostgreSQL (Neon DB) or SQLite (tests)."""
    if database_url.startswith("sqlite"):
        kwargs: dict[str, object] = {
            "connect_args": {"check_same_thread": False},
        }
        if ":memory:" in database_url or database_url == "sqlite://":
            kwargs["poolclass"] = StaticPool
        return create_engine(database_url, **kwargs)

    return create_engine(
        database_url,
        poolclass=QueuePool,
        pool_pre_ping=True,
        pool_recycle=240,
        pool_size=5,
        max_overflow=10,
    )


def ensure_performance_indexes(engine: Engine) -> None:
    """Safely create timestamp and composite query indexes if missing on existing tables."""
    statements = (
        "CREATE INDEX IF NOT EXISTS ix_verdicts_checked_at ON verdicts (checked_at)",
        "CREATE INDEX IF NOT EXISTS ix_verdicts_verdict_source ON verdicts (verdict, source)",
        "CREATE INDEX IF NOT EXISTS ix_reports_status_created_at ON reports (status, created_at)",
    )
    with engine.begin() as conn:
        for ddl in statements:
            conn.execute(text(ddl))


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    """Return a configured SQLAlchemy sessionmaker."""
    return sessionmaker(
        bind=engine,
        autoflush=False,
        autocommit=False,
        expire_on_commit=False,
    )


def check_db_connection(session: Session) -> bool:
    """Execute a lightweight query to verify database reachability."""
    try:
        session.execute(text("SELECT 1"))
        return True
    except SQLAlchemyError as exc:
        logger.warning("Database connectivity check failed: %s", exc)
        return False


def get_db(request: Request) -> Generator[Session, None, None]:
    """FastAPI dependency yielding a scoped SQLAlchemy session."""
    session_factory: sessionmaker[Session] | None = getattr(
        request.app.state, "session_factory", None
    )
    if session_factory is None:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database is not initialized.",
        )

    db = session_factory()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
