"""AtlasPay — Persistence service (Python + SQLAlchemy 2.x + PostgreSQL).

Same business case and database invariants as atlaspay_prisma.ts:
- tenant-scoped, idempotent transfers between ACTIVE accounts of one currency
- deterministic row locks, conditional debit, atomic credit and ledger entries
- audit + transactional outbox, committed together with the transfer
- cursor-paginated movement history and optimistic concurrency on edits
- leased outbox publisher that performs network I/O OUTSIDE the DB transaction

DDL constraints live in Alembic migrations in a real project. This single
file deliberately includes models and services together for code reading.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal, Protocol
from uuid import UUID, uuid4

# Importaciones de SQLAlchemy para definir modelos y consultas.
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
    and_,
    func,
    or_,
    select,
    text,
    tuple_,
    update,
)
# Tipos y operaciones específicas de PostgreSQL para SQLAlchemy.
from sqlalchemy.dialects.postgresql import JSONB, UUID as PG_UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.exc import DBAPIError
# Componentes asíncronos de SQLAlchemy para sesiones y conexión.
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
# Componentes ORM de SQLAlchemy para declarar las entidades.
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

logger = logging.getLogger(__name__)


# ──────────────────────── Database models ─────────────────────────

# Clase base declarativa de SQLAlchemy.
class Base(DeclarativeBase):
    pass


# Modelo SQLAlchemy de las cuentas.
class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (
        CheckConstraint("balance_cents >= 0", name="balance_nonnegative"),
        Index("ix_accounts_tenant_owner", "tenant_id", "owner_user_id"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    owner_user_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    balance_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    display_name: Mapped[str] = mapped_column(String(100), nullable=False)
    version: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


# Modelo SQLAlchemy de las transferencias.
class Transfer(Base):
    __tablename__ = "transfers"
    __table_args__ = (
        UniqueConstraint("tenant_id", "idempotency_key", name="uq_transfer_idem"),
        CheckConstraint("amount_cents > 0", name="transfer_amount_positive"),
        CheckConstraint(
            "from_account_id <> to_account_id", name="different_transfer_accounts"
        ),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    from_account_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("accounts.id"), nullable=False
    )
    to_account_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("accounts.id"), nullable=False
    )
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    currency: Mapped[str] = mapped_column(String(3), nullable=False)
    idempotency_key: Mapped[str] = mapped_column(String(128), nullable=False)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


# Modelo SQLAlchemy de los movimientos contables.
class LedgerEntry(Base):
    __tablename__ = "ledger_entries"
    __table_args__ = (
        Index(
            "ix_ledger_tenant_account_cursor",
            "tenant_id", "account_id", "created_at", "id",
        ),
        UniqueConstraint("transfer_id", "account_id", name="uq_ledger_transfer_account"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    transfer_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("transfers.id"), nullable=False
    )
    account_id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True), ForeignKey("accounts.id"), nullable=False
    )
    delta_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


# Modelo SQLAlchemy de los eventos pendientes.
class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    __table_args__ = (
        Index("ix_outbox_pending", "published_at", "claimed_until", "created_at"),
    )

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    aggregate_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    event_type: Mapped[str] = mapped_column(String(80), nullable=False)
    payload: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, server_default="0")
    claim_token: Mapped[UUID | None] = mapped_column(PG_UUID(as_uuid=True))
    claimed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


# Modelo SQLAlchemy de los eventos de auditoría.
class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), primary_key=True)
    tenant_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    actor_user_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    action: Mapped[str] = mapped_column(String(80), nullable=False)
    resource_id: Mapped[UUID] = mapped_column(PG_UUID(as_uuid=True), nullable=False)
    details: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )


# Motor y pool compartidos de SQLAlchemy; cada operación usa su propia sesión.
engine = create_async_engine(
    os.environ["DATABASE_URL"],  # e.g. postgresql+asyncpg://...
    pool_size=12,
    max_overflow=0,
    pool_pre_ping=True,
)
# Fábrica de sesiones asíncronas de SQLAlchemy.
SessionFactory = async_sessionmaker(engine, expire_on_commit=False)


async def close_database() -> None:
    await engine.dispose()


# ───────────────────────── Domain contracts ─────────────────────────

@dataclass(frozen=True, slots=True)
class TransferCommand:
    tenant_id: UUID
    actor_user_id: UUID
    from_account_id: UUID
    to_account_id: UUID
    currency: Literal["PEN", "USD"]
    amount_cents: int
    idempotency_key: str


@dataclass(frozen=True, slots=True)
class TransferReceipt:
    id: UUID
    status: str
    amount_cents: int
    created_at: datetime
    replayed: bool


@dataclass(frozen=True, slots=True)
class MovementCursor:
    created_at: datetime
    id: UUID


@dataclass(frozen=True, slots=True)
class MovementItem:
    id: UUID
    transfer_id: UUID
    delta_cents: int
    created_at: datetime


@dataclass(frozen=True, slots=True)
class MovementPage:
    data: list[MovementItem]
    next_cursor: MovementCursor | None


class DomainError(Exception):
    def __init__(self, code: str, message: str) -> None:
        self.code = code
        super().__init__(message)


def transfer_hash(command: TransferCommand) -> str:
    canonical = "|".join([
        str(command.tenant_id),
        str(command.actor_user_id),
        str(command.from_account_id),
        str(command.to_account_id),
        str(command.amount_cents),
        command.currency,
    ])
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def assert_transfer_command(command: TransferCommand) -> None:
    if (
        command.amount_cents <= 0
        or command.from_account_id == command.to_account_id
        or not (8 <= len(command.idempotency_key) <= 128)
        or not all(ch.isascii() and (ch.isalnum() or ch in "_-")
                   for ch in command.idempotency_key)
    ):
        raise DomainError("INVALID_TRANSFER", "Transferencia inválida")


def is_retryable_transaction_error(error: DBAPIError) -> bool:
    # PostgreSQL: serialization_failure or deadlock_detected.
    driver_error = error.orig
    return getattr(driver_error, "sqlstate", None) in {"40001", "40P01"}


# ───────────────────── Transactional transfer ──────────────────────

class TransferService:
    def __init__(self, sessions: async_sessionmaker[AsyncSession] = SessionFactory):
        self.sessions = sessions

    async def execute(self, command: TransferCommand) -> TransferReceipt:
        assert_transfer_command(command)
        digest = transfer_hash(command)

        for attempt in range(1, 4):
            try:
                return await self._execute_once(command, digest)
            except DBAPIError as error:
                if attempt == 3 or not is_retryable_transaction_error(error):
                    raise
                await asyncio.sleep(attempt * 0.035)

        raise RuntimeError("Unreachable")

    async def _execute_once(
        self, command: TransferCommand, digest: str
    ) -> TransferReceipt:
        transfer_id = uuid4()

        async with self.sessions() as session:
            async with session.begin():
                # Conflict on (tenant_id, idempotency_key) waits for any
                # concurrent insert; only the first committed call can win.
                # Inserción SQLAlchemy para reservar la clave de idempotencia.
                reservation = await session.scalar(
                    pg_insert(Transfer)
                    .values(
                        id=transfer_id,
                        tenant_id=command.tenant_id,
                        actor_user_id=command.actor_user_id,
                        from_account_id=command.from_account_id,
                        to_account_id=command.to_account_id,
                        amount_cents=command.amount_cents,
                        currency=command.currency,
                        idempotency_key=command.idempotency_key,
                        request_hash=digest,
                        status="COMPLETED",
                    )
                    .on_conflict_do_nothing(
                        index_elements=[Transfer.tenant_id, Transfer.idempotency_key]
                    )
                    .returning(Transfer.id)
                )

                if reservation is None:
                    # Consulta SQLAlchemy para recuperar una transferencia existente.
                    existing = await session.scalar(
                        select(Transfer).where(
                            Transfer.tenant_id == command.tenant_id,
                            Transfer.idempotency_key == command.idempotency_key,
                        )
                    )
                    if existing is None or existing.request_hash != digest:
                        raise DomainError(
                            "IDEMPOTENCY_CONFLICT",
                            "La clave ya se utilizó para otra transferencia",
                        )
                    return TransferReceipt(
                        id=existing.id,
                        status=existing.status,
                        amount_cents=existing.amount_cents,
                        created_at=existing.created_at,
                        replayed=True,
                    )

                # Lock both accounts in a deterministic order. The lock lives
                # until this transaction commits or rolls back.
                # Consulta SQLAlchemy que bloquea las cuentas en orden determinista.
                rows = (await session.scalars(
                    select(Account)
                    .where(
                        Account.tenant_id == command.tenant_id,
                        Account.id.in_([
                            command.from_account_id,
                            command.to_account_id,
                        ]),
                    )
                    .order_by(Account.id)
                    .with_for_update()
                )).all()

                if len(rows) != 2:
                    raise DomainError("ACCOUNT_NOT_FOUND", "Cuenta inexistente")

                accounts = {account.id: account for account in rows}
                source = accounts[command.from_account_id]
                target = accounts[command.to_account_id]

                if source.owner_user_id != command.actor_user_id:
                    raise DomainError("ACCOUNT_FORBIDDEN", "Cuenta no autorizada")
                if source.status != "ACTIVE" or target.status != "ACTIVE":
                    raise DomainError("ACCOUNT_INACTIVE", "Cuenta inactiva")
                if (
                    source.currency != command.currency
                    or target.currency != command.currency
                ):
                    raise DomainError("CURRENCY_MISMATCH", "Monedas incompatibles")
                if source.balance_cents < command.amount_cents:
                    raise DomainError("INSUFFICIENT_FUNDS", "Saldo insuficiente")

                # Conditional SQL updates, even after acquiring the row locks.
                # Actualización SQLAlchemy que realiza el débito de forma condicional.
                debited = await session.scalar(
                    update(Account)
                    .where(
                        Account.id == source.id,
                        Account.tenant_id == command.tenant_id,
                        Account.balance_cents >= command.amount_cents,
                    )
                    .values(
                        balance_cents=Account.balance_cents - command.amount_cents,
                        version=Account.version + 1,
                    )
                    .returning(Account.id)
                )
                if debited is None:
                    raise DomainError("INSUFFICIENT_FUNDS", "Saldo insuficiente")

                # Actualización SQLAlchemy que acredita la cuenta destino.
                await session.execute(
                    update(Account)
                    .where(Account.id == target.id)
                    .values(
                        balance_cents=Account.balance_cents + command.amount_cents,
                        version=Account.version + 1,
                    )
                )

                session.add_all([
                    LedgerEntry(
                        id=uuid4(),
                        tenant_id=command.tenant_id,
                        transfer_id=transfer_id,
                        account_id=source.id,
                        delta_cents=-command.amount_cents,
                    ),
                    LedgerEntry(
                        id=uuid4(),
                        tenant_id=command.tenant_id,
                        transfer_id=transfer_id,
                        account_id=target.id,
                        delta_cents=command.amount_cents,
                    ),
                    AuditEvent(
                        id=uuid4(),
                        tenant_id=command.tenant_id,
                        actor_user_id=command.actor_user_id,
                        action="transfer.completed",
                        resource_id=transfer_id,
                        details={
                            "fromAccountId": str(source.id),
                            "toAccountId": str(target.id),
                            "amountCents": str(command.amount_cents),
                            "currency": command.currency,
                        },
                    ),
                    OutboxEvent(
                        id=uuid4(),
                        tenant_id=command.tenant_id,
                        aggregate_id=transfer_id,
                        event_type="transfer.completed",
                        payload={
                            "transferId": str(transfer_id),
                            "tenantId": str(command.tenant_id),
                            "amountCents": str(command.amount_cents),
                            "currency": command.currency,
                        },
                        attempts=0,
                    ),
                ])

                # Insert the dependent records before reading DB defaults.
                # SQLAlchemy envía las entidades pendientes antes de leer sus valores.
                await session.flush()
                # SQLAlchemy recupera la transferencia recién insertada.
                transfer = await session.get(Transfer, transfer_id)
                assert transfer is not None

                return TransferReceipt(
                    id=transfer.id,
                    status=transfer.status,
                    amount_cents=transfer.amount_cents,
                    created_at=transfer.created_at,
                    replayed=False,
                )


# ─────────────────── Cursor-paginated ledger ────────────────────────

async def list_movements(
    *,
    tenant_id: UUID,
    actor_user_id: UUID,
    account_id: UUID,
    limit: int = 25,
    cursor: MovementCursor | None = None,
) -> MovementPage:
    async with SessionFactory() as session:
        # Consulta SQLAlchemy para comprobar la propiedad de la cuenta.
        owned_account = await session.scalar(
            select(Account.id).where(
                Account.id == account_id,
                Account.tenant_id == tenant_id,
                Account.owner_user_id == actor_user_id,
            )
        )
        if owned_account is None:
            raise DomainError("ACCOUNT_NOT_FOUND", "Cuenta no encontrada")

        size = min(max(limit, 1), 100)
        conditions = [
            LedgerEntry.tenant_id == tenant_id,
            LedgerEntry.account_id == account_id,
        ]
        if cursor is not None:
            conditions.append(
                tuple_(LedgerEntry.created_at, LedgerEntry.id) <
                tuple_(cursor.created_at, cursor.id)
            )

        # Consulta SQLAlchemy para obtener la página de movimientos.
        rows = (await session.scalars(
            select(LedgerEntry)
            .where(and_(*conditions))
            .order_by(LedgerEntry.created_at.desc(), LedgerEntry.id.desc())
            .limit(size + 1)
        )).all()

    items = [
        MovementItem(
            id=row.id,
            transfer_id=row.transfer_id,
            delta_cents=row.delta_cents,
            created_at=row.created_at,
        )
        for row in rows[:size]
    ]
    last = items[-1] if items else None
    next_cursor = (
        MovementCursor(last.created_at, last.id)
        if len(rows) > size and last is not None
        else None
    )
    return MovementPage(data=items, next_cursor=next_cursor)


# ───────────────────── Optimistic concurrency ───────────────────────

async def rename_account(
    *,
    tenant_id: UUID,
    actor_user_id: UUID,
    account_id: UUID,
    expected_version: int,
    display_name: str,
) -> int:
    name = display_name.strip()
    if not name or len(name) > 100:
        raise DomainError("INVALID_TRANSFER", "Nombre inválido")

    async with SessionFactory() as session:
        async with session.begin():
            # Actualización SQLAlchemy con control de versión optimista.
            updated = await session.scalar(
                update(Account)
                .where(
                    Account.id == account_id,
                    Account.tenant_id == tenant_id,
                    Account.owner_user_id == actor_user_id,
                    Account.version == expected_version,
                )
                .values(
                    display_name=name,
                    version=Account.version + 1,
                )
                .returning(Account.version)
            )
            if updated is None:
                raise DomainError(
                    "VERSION_CONFLICT", "Registro modificado o no disponible"
                )
            return updated


# ──────────────────── Transactional outbox ──────────────────────────

class EventPublisher(Protocol):
    async def publish(
        self, *, event_id: UUID, type: str, payload: dict[str, Any]
    ) -> None: ...


async def dispatch_outbox_batch(
    publisher: EventPublisher,
    limit: int = 50,
) -> int:
    token = uuid4()
    batch_size = min(max(limit, 1), 100)

    # Lease is committed first. No transaction is held while publishing.
    # SELECT FOR UPDATE SKIP LOCKED spreads work across dispatcher processes.
    # Consulta SQLAlchemy que selecciona eventos disponibles para reclamar.
    candidates = (
        select(OutboxEvent.id)
        .where(
            OutboxEvent.published_at.is_(None),
            or_(
                OutboxEvent.claimed_until.is_(None),
                OutboxEvent.claimed_until < func.now(),
            ),
        )
        .order_by(OutboxEvent.created_at, OutboxEvent.id)
        .limit(batch_size)
        .with_for_update(skip_locked=True)
        .cte("batch")
    )

    # Sentencia SQLAlchemy que reclama y alquila los eventos seleccionados.
    claim_statement = (
        update(OutboxEvent)
        .where(OutboxEvent.id.in_(select(candidates.c.id)))
        .values(
            claim_token=token,
            claimed_until=func.now() + text("interval '60 seconds'"),
            attempts=OutboxEvent.attempts + 1,
        )
        .returning(
            OutboxEvent.id,
            OutboxEvent.event_type,
            OutboxEvent.payload,
        )
    )

    async with SessionFactory() as session:
        async with session.begin():
            # SQLAlchemy ejecuta la reclamación dentro de una transacción breve.
            claimed = (await session.execute(claim_statement)).all()

    published = 0
    for event_id, event_type, payload in claimed:
        try:
            await publisher.publish(
                event_id=event_id,
                type=event_type,
                payload=payload,
            )

            async with SessionFactory() as session:
                async with session.begin():
                    # Actualización SQLAlchemy que marca el evento como publicado.
                    await session.execute(
                        update(OutboxEvent)
                        .where(
                            OutboxEvent.id == event_id,
                            OutboxEvent.claim_token == token,
                            OutboxEvent.published_at.is_(None),
                        )
                        .values(
                            published_at=func.now(),
                            claim_token=None,
                            claimed_until=None,
                        )
                    )
            published += 1
        except Exception:
            # A failed publisher keeps the row leased until expiry.
            # Consumers must deduplicate by event_id (at-least-once delivery).
            logger.exception("outbox.publish.failed", extra={"event_id": str(event_id)})

    return published
