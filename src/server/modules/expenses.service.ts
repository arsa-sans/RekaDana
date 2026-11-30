import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type {
  ActiveEventRecord,
  ActiveExpenseRequestRecord,
  ActivePaymentRecord,
  ExpenseRequestStatus,
} from "@/server/authorization";
import { db, type DB } from "@/server/db";
import {
  budgetItems,
  budgetVersions,
  expenseRequests,
  paymentReversals,
  payments,
  users,
} from "@/server/db/schema";
import { formatCentsToDecimal, parseDecimalToCents } from "@/server/finance/decimal";
import { getPgErrorCode } from "@/server/http/request";
import type { PaginationMeta } from "@/server/http/response";
import type {
  CreateExpenseRequestInput,
  PostPaymentInput,
} from "@/server/validation/expenses";

const ZERO_CENTS = BigInt(0);

type DbExecutor = Pick<DB, "select" | "insert" | "update" | "execute">;

export class ExpenseRequestNotFoundError extends Error {
  constructor() {
    super("Permintaan pengeluaran tidak ditemukan.");
    this.name = "ExpenseRequestNotFoundError";
  }
}

export class PaymentNotFoundError extends Error {
  constructor() {
    super("Pembayaran tidak ditemukan.");
    this.name = "PaymentNotFoundError";
  }
}

export class NoApprovedBudgetError extends Error {
  constructor() {
    super("Kegiatan belum memiliki versi anggaran aktif yang disetujui.");
    this.name = "NoApprovedBudgetError";
  }
}

export class BudgetVersionMismatchError extends Error {
  constructor() {
    super("Versi anggaran untuk pengajuan ini sudah tidak aktif. Ajukan ulang pada versi anggaran terbaru.");
    this.name = "BudgetVersionMismatchError";
  }
}

export class BudgetItemNotFoundError extends Error {
  constructor() {
    super("Pos anggaran tidak ditemukan pada versi anggaran yang disetujui.");
    this.name = "BudgetItemNotFoundError";
  }
}

export class ExpenseRequestStatusError extends Error {
  constructor(message = "Status pengajuan pengeluaran tidak memenuhi syarat untuk tindakan ini.") {
    super(message);
    this.name = "ExpenseRequestStatusError";
  }
}

export class ExpenseSelfApprovalForbiddenError extends Error {
  constructor() {
    super("Anda tidak dapat menyetujui permintaan pengeluaran yang Anda ajukan sendiri.");
    this.name = "ExpenseSelfApprovalForbiddenError";
  }
}

export class ExceedsRequestedAmountError extends Error {
  constructor() {
    super("Nominal yang disetujui tidak boleh melebihi nominal yang diajukan.");
    this.name = "ExceedsRequestedAmountError";
  }
}

export class OverBudgetError extends Error {
  constructor(message = "Nominal persetujuan melebihi sisa anggaran yang tersedia.") {
    super(message);
    this.name = "OverBudgetError";
  }
}

export class ExceedsRemainingAmountError extends Error {
  constructor(message = "Nominal pembayaran melebihi sisa tagihan yang disetujui.") {
    super(message);
    this.name = "ExceedsRemainingAmountError";
  }
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("Kunci idempotensi sudah digunakan untuk transaksi atau nominal yang berbeda.");
    this.name = "IdempotencyConflictError";
  }
}

export class ExceedsReversibleAmountError extends Error {
  constructor(message = "Nominal pembatalan melebihi sisa nilai pembayaran yang dapat dibatalkan.") {
    super(message);
    this.name = "ExceedsReversibleAmountError";
  }
}

export class InvalidAmountError extends Error {
  constructor(message = "Nominal harus lebih besar dari nol.") {
    super(message);
    this.name = "InvalidAmountError";
  }
}

export type ExpenseRequestResponse = {
  id: string;
  eventId: string;
  budgetVersionId: string;
  budgetItemId: string | null;
  requestedBy: string;
  requesterName: string | null;
  title: string;
  description: string | null;
  requestedAmount: string;
  approvedAmount: string | null;
  status: ExpenseRequestStatus;
  reviewedBy: string | null;
  reviewerName: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentReversalResponse = {
  id: string;
  paymentId: string;
  amount: string;
  reason: string;
  reversedBy: string;
  reversedByName: string | null;
  reversedAt: Date;
  createdAt: Date;
};

export type PaymentResponse = {
  id: string;
  expenseRequestId: string;
  amount: string;
  postedBy: string;
  postedByName: string | null;
  postedAt: Date;
  notes: string | null;
  isReversed: boolean;
  idempotencyKey: string;
  netAmount: string;
  totalReversedAmount: string;
  remainingReversibleAmount: string;
  reversals: PaymentReversalResponse[];
  createdAt: Date;
};

export type ExpenseSummaryResponse = {
  requestedAmount: string;
  approvedAmount: string;
  totalPaidNet: string;
  remainingBalance: string;
  isFullyPaid: boolean;
  paymentCount: number;
};

export type ExpenseRequestDetailResponse = {
  request: ExpenseRequestResponse;
  payments: PaymentResponse[];
  summary: ExpenseSummaryResponse;
};

export type PostPaymentResult = {
  statusCode: 200 | 201;
  data: PaymentResponse & {
    isDuplicateReplay: boolean;
    requestStatus: ExpenseRequestStatus;
    totalPaidNet: string;
    remainingBalance: string;
  };
};

export type ReversePaymentResult = {
  reversal: PaymentReversalResponse;
  payment: PaymentResponse;
  requestStatus: ExpenseRequestStatus;
  totalPaidNet: string;
  remainingBalance: string;
};

async function resolveUserNames(
  executor: DbExecutor,
  userIds: (string | null | undefined)[]
): Promise<Map<string, string>> {
  const uniqueIds = Array.from(
    new Set(userIds.filter((id): id is string => Boolean(id)))
  );
  if (uniqueIds.length === 0) {
    return new Map();
  }

  const rows = await executor
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, uniqueIds));

  return new Map(rows.map((row) => [row.id, row.name]));
}

function serializeExpenseRequest(
  row: ActiveExpenseRequestRecord,
  nameMap: Map<string, string>
): ExpenseRequestResponse {
  return {
    id: row.id,
    eventId: row.eventId,
    budgetVersionId: row.budgetVersionId,
    budgetItemId: row.budgetItemId,
    requestedBy: row.requestedBy,
    requesterName: nameMap.get(row.requestedBy) ?? null,
    title: row.title,
    description: row.description,
    requestedAmount: row.requestedAmount,
    approvedAmount: row.approvedAmount,
    status: row.status,
    reviewedBy: row.reviewedBy,
    reviewerName: row.reviewedBy ? (nameMap.get(row.reviewedBy) ?? null) : null,
    reviewedAt: row.reviewedAt,
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializePaymentWithReversals(
  payment: ActivePaymentRecord,
  reversals: (typeof paymentReversals.$inferSelect)[],
  nameMap: Map<string, string>
): PaymentResponse {
  const originalCents = parseDecimalToCents(payment.amount);
  let totalReversedCents = ZERO_CENTS;
  const serializedReversals: PaymentReversalResponse[] = reversals.map((rev) => {
    totalReversedCents += parseDecimalToCents(rev.amount);
    return {
      id: rev.id,
      paymentId: rev.paymentId,
      amount: rev.amount,
      reason: rev.reason,
      reversedBy: rev.reversedBy,
      reversedByName: nameMap.get(rev.reversedBy) ?? null,
      reversedAt: rev.reversedAt,
      createdAt: rev.createdAt,
    };
  });

  const netCents =
    originalCents > totalReversedCents ? originalCents - totalReversedCents : ZERO_CENTS;

  return {
    id: payment.id,
    expenseRequestId: payment.expenseRequestId,
    amount: payment.amount,
    postedBy: payment.postedBy,
    postedByName: nameMap.get(payment.postedBy) ?? null,
    postedAt: payment.postedAt,
    notes: payment.notes,
    isReversed: payment.isReversed,
    idempotencyKey: payment.idempotencyKey,
    netAmount: formatCentsToDecimal(netCents),
    totalReversedAmount: formatCentsToDecimal(totalReversedCents),
    remainingReversibleAmount: formatCentsToDecimal(netCents),
    reversals: serializedReversals,
    createdAt: payment.createdAt,
  };
}

async function lockEventRow(executor: DbExecutor, eventId: string): Promise<void> {
  const result = await executor.execute<{ id: string }>(sql`
    SELECT id FROM events WHERE id = ${eventId} AND is_active = true FOR UPDATE
  `);
  if (!result.rows[0]) {
    throw new ExpenseRequestNotFoundError();
  }
}

async function lockExpenseRequestRow(
  executor: DbExecutor,
  requestId: string
): Promise<ActiveExpenseRequestRecord> {
  const result = await executor.execute<{
    id: string;
    event_id: string;
    budget_version_id: string;
    budget_item_id: string | null;
    requested_by: string;
    title: string;
    description: string | null;
    requested_amount: string;
    approved_amount: string | null;
    status: ExpenseRequestStatus;
    reviewed_by: string | null;
    reviewed_at: Date | null;
    rejection_reason: string | null;
    created_at: Date;
    updated_at: Date;
  }>(sql`
    SELECT id, event_id, budget_version_id, budget_item_id, requested_by,
           title, description, requested_amount, approved_amount, status,
           reviewed_by, reviewed_at, rejection_reason, created_at, updated_at
    FROM expense_requests
    WHERE id = ${requestId}
    FOR UPDATE
  `);

  const row = result.rows[0];
  if (!row) {
    throw new ExpenseRequestNotFoundError();
  }

  return {
    id: row.id,
    eventId: row.event_id,
    budgetVersionId: row.budget_version_id,
    budgetItemId: row.budget_item_id,
    requestedBy: row.requested_by,
    title: row.title,
    description: row.description,
    requestedAmount: row.requested_amount,
    approvedAmount: row.approved_amount,
    status: row.status,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at) : null,
    rejectionReason: row.rejection_reason,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

async function lockPaymentRow(
  executor: DbExecutor,
  paymentId: string
): Promise<ActivePaymentRecord> {
  const result = await executor.execute<{
    id: string;
    expense_request_id: string;
    idempotency_key: string;
    amount: string;
    posted_by: string;
    posted_at: Date;
    notes: string | null;
    is_reversed: boolean;
    created_at: Date;
  }>(sql`
    SELECT id, expense_request_id, idempotency_key, amount, posted_by,
           posted_at, notes, is_reversed, created_at
    FROM payments
    WHERE id = ${paymentId}
    FOR UPDATE
  `);

  const row = result.rows[0];
  if (!row) {
    throw new PaymentNotFoundError();
  }

  return {
    id: row.id,
    expenseRequestId: row.expense_request_id,
    idempotencyKey: row.idempotency_key,
    amount: row.amount,
    postedBy: row.posted_by,
    postedAt: new Date(row.posted_at),
    notes: row.notes,
    isReversed: row.is_reversed,
    createdAt: new Date(row.created_at),
  };
}

async function getActiveApprovedBudgetVersion(executor: DbExecutor, eventId: string) {
  const [version] = await executor
    .select({
      id: budgetVersions.id,
      snapshotTotal: budgetVersions.snapshotTotal,
    })
    .from(budgetVersions)
    .where(and(eq(budgetVersions.eventId, eventId), eq(budgetVersions.status, "approved")))
    .limit(1);

  return version ?? null;
}

async function computeRequestNetPaidCents(
  executor: DbExecutor,
  expenseRequestId: string
): Promise<bigint> {
  const paymentRows = await executor
    .select({ id: payments.id, amount: payments.amount })
    .from(payments)
    .where(eq(payments.expenseRequestId, expenseRequestId));

  if (paymentRows.length === 0) {
    return ZERO_CENTS;
  }

  const paymentIds = paymentRows.map((p) => p.id);
  const reversalRows = await executor
    .select({ amount: paymentReversals.amount })
    .from(paymentReversals)
    .where(inArray(paymentReversals.paymentId, paymentIds));

  let paidCents = ZERO_CENTS;
  for (const row of paymentRows) {
    paidCents += parseDecimalToCents(row.amount);
  }
  for (const rev of reversalRows) {
    paidCents -= parseDecimalToCents(rev.amount);
  }

  return paidCents > ZERO_CENTS ? paidCents : ZERO_CENTS;
}

async function fetchPaymentsWithReversals(
  executor: DbExecutor,
  expenseRequestId: string
): Promise<PaymentResponse[]> {
  const paymentRows = await executor
    .select()
    .from(payments)
    .where(eq(payments.expenseRequestId, expenseRequestId))
    .orderBy(asc(payments.postedAt), asc(payments.id));

  if (paymentRows.length === 0) {
    return [];
  }

  const paymentIds = paymentRows.map((p) => p.id);
  const reversalRows = await executor
    .select()
    .from(paymentReversals)
    .where(inArray(paymentReversals.paymentId, paymentIds))
    .orderBy(asc(paymentReversals.reversedAt), asc(paymentReversals.id));

  const userIds = [
    ...paymentRows.map((p) => p.postedBy),
    ...reversalRows.map((r) => r.reversedBy),
  ];
  const nameMap = await resolveUserNames(executor, userIds);

  const reversalsByPayment = new Map<string, (typeof paymentReversals.$inferSelect)[]>();
  for (const rev of reversalRows) {
    const group = reversalsByPayment.get(rev.paymentId);
    if (group) {
      group.push(rev);
    } else {
      reversalsByPayment.set(rev.paymentId, [rev]);
    }
  }

  return paymentRows.map((payment) =>
    serializePaymentWithReversals(
      payment,
      reversalsByPayment.get(payment.id) ?? [],
      nameMap
    )
  );
}

export async function listEventExpenseRequests(params: {
  event: ActiveEventRecord;
  page: number;
  limit: number;
  offset?: number;
  status?: ExpenseRequestStatus;
}): Promise<{ items: ExpenseRequestResponse[]; pagination: PaginationMeta }> {
  const conditions = [eq(expenseRequests.eventId, params.event.id)];
  if (params.status) {
    conditions.push(eq(expenseRequests.status, params.status));
  }
  const whereClause = and(...conditions);

  const offset = params.offset ?? (params.page - 1) * params.limit;
  const resolvedPage =
    params.offset !== undefined ? Math.floor(params.offset / params.limit) + 1 : params.page;

  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(expenseRequests)
    .where(whereClause);

  const total = countRow?.count ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / params.limit);

  const rows = await db
    .select()
    .from(expenseRequests)
    .where(whereClause)
    .orderBy(desc(expenseRequests.createdAt), desc(expenseRequests.id))
    .limit(params.limit)
    .offset(offset);

  const nameMap = await resolveUserNames(
    db,
    rows.flatMap((row) => [row.requestedBy, row.reviewedBy])
  );

  return {
    items: rows.map((row) => serializeExpenseRequest(row, nameMap)),
    pagination: {
      page: resolvedPage,
      limit: params.limit,
      total,
      totalPages,
      hasNext: offset + rows.length < total,
      hasPrev: offset > 0,
    },
  };
}

export async function createExpenseRequest(params: {
  event: ActiveEventRecord;
  userId: string;
  input: CreateExpenseRequestInput;
  requestId: string;
}): Promise<ExpenseRequestResponse> {
  return db.transaction(async (tx) => {
    await lockEventRow(tx, params.event.id);

    const activeVersion = await getActiveApprovedBudgetVersion(tx, params.event.id);
    if (!activeVersion) {
      throw new NoApprovedBudgetError();
    }

    if (
      params.input.budgetVersionId !== undefined &&
      params.input.budgetVersionId !== activeVersion.id
    ) {
      throw new BudgetVersionMismatchError();
    }

    let resolvedBudgetItemId: string | null = null;
    if (params.input.budgetItemId) {
      const [item] = await tx
        .select({ id: budgetItems.id })
        .from(budgetItems)
        .where(
          and(
            eq(budgetItems.id, params.input.budgetItemId),
            eq(budgetItems.budgetVersionId, activeVersion.id)
          )
        )
        .limit(1);

      if (!item) {
        throw new BudgetItemNotFoundError();
      }
      resolvedBudgetItemId = item.id;
    }

    const [created] = await tx
      .insert(expenseRequests)
      .values({
        eventId: params.event.id,
        budgetVersionId: activeVersion.id,
        budgetItemId: resolvedBudgetItemId,
        requestedBy: params.userId,
        title: params.input.title,
        description: params.input.description ?? null,
        requestedAmount: params.input.requestedAmount,
        status: "submitted",
      })
      .returning();

    if (!created) {
      throw new Error("Gagal menyimpan permintaan pengeluaran.");
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.event.organizationId,
        action: "expense_request.created",
        objectType: "expense_request",
        objectId: created.id,
        requestId: params.requestId,
        afterState: {
          eventId: created.eventId,
          budgetVersionId: created.budgetVersionId,
          budgetItemId: created.budgetItemId,
          title: created.title,
          requestedAmount: created.requestedAmount,
          status: created.status,
        },
      },
      tx
    );

    const nameMap = await resolveUserNames(tx, [created.requestedBy]);
    return serializeExpenseRequest(created, nameMap);
  });
}

export async function getExpenseRequestDetail(params: {
  expenseRequest: ActiveExpenseRequestRecord;
}): Promise<ExpenseRequestDetailResponse> {
  const { expenseRequest } = params;

  const [nameMap, paymentList] = await Promise.all([
    resolveUserNames(db, [expenseRequest.requestedBy, expenseRequest.reviewedBy]),
    fetchPaymentsWithReversals(db, expenseRequest.id),
  ]);

  let totalPaidNetCents = ZERO_CENTS;
  for (const payment of paymentList) {
    totalPaidNetCents += parseDecimalToCents(payment.netAmount);
  }

  const approvedCents = expenseRequest.approvedAmount
    ? parseDecimalToCents(expenseRequest.approvedAmount)
    : ZERO_CENTS;
  const remainingCents =
    approvedCents > totalPaidNetCents ? approvedCents - totalPaidNetCents : ZERO_CENTS;

  return {
    request: serializeExpenseRequest(expenseRequest, nameMap),
    payments: paymentList,
    summary: {
      requestedAmount: expenseRequest.requestedAmount,
      approvedAmount: formatCentsToDecimal(approvedCents),
      totalPaidNet: formatCentsToDecimal(totalPaidNetCents),
      remainingBalance: formatCentsToDecimal(remainingCents),
      isFullyPaid: approvedCents > ZERO_CENTS && remainingCents === ZERO_CENTS,
      paymentCount: paymentList.length,
    },
  };
}

export async function approveExpenseRequest(params: {
  expenseRequest: ActiveExpenseRequestRecord;
  event: ActiveEventRecord;
  userId: string;
  approvedAmount?: string;
  requestId: string;
}): Promise<ExpenseRequestResponse> {
  const { expenseRequest, event, userId, requestId } = params;

  if (expenseRequest.requestedBy === userId) {
    throw new ExpenseSelfApprovalForbiddenError();
  }
  if (expenseRequest.status !== "submitted") {
    throw new ExpenseRequestStatusError(
      "Hanya pengajuan pengeluaran berstatus 'diajukan' yang dapat disetujui."
    );
  }

  return db.transaction(async (tx) => {
    // Lock order: events -> expense_requests -> payments to prevent deadlocks across concurrent ops.
    await lockEventRow(tx, event.id);
    const locked = await lockExpenseRequestRow(tx, expenseRequest.id);

    if (locked.requestedBy === userId) {
      throw new ExpenseSelfApprovalForbiddenError();
    }
    if (locked.status !== "submitted") {
      throw new ExpenseRequestStatusError(
        "Hanya pengajuan pengeluaran berstatus 'diajukan' yang dapat disetujui."
      );
    }

    const activeVersion = await getActiveApprovedBudgetVersion(tx, event.id);
    if (!activeVersion) {
      throw new NoApprovedBudgetError();
    }
    if (locked.budgetVersionId !== activeVersion.id) {
      throw new BudgetVersionMismatchError();
    }

    const requestedCents = parseDecimalToCents(locked.requestedAmount);
    const approveCents = params.approvedAmount
      ? parseDecimalToCents(params.approvedAmount)
      : requestedCents;

    if (approveCents <= ZERO_CENTS) {
      throw new InvalidAmountError();
    }
    if (approveCents > requestedCents) {
      throw new ExceedsRequestedAmountError();
    }

    const committedRows = await tx
      .select({
        id: expenseRequests.id,
        budgetItemId: expenseRequests.budgetItemId,
        approvedAmount: expenseRequests.approvedAmount,
        requestedAmount: expenseRequests.requestedAmount,
        status: expenseRequests.status,
      })
      .from(expenseRequests)
      .where(
        and(
          eq(expenseRequests.eventId, event.id),
          inArray(expenseRequests.status, ["approved", "partially_paid", "paid"]),
          ne(expenseRequests.id, locked.id)
        )
      );

    // Fetch all event payments so actual_net includes any legacy or cancelled-edge transactions.
    const eventPayments = await tx
      .select({
        id: payments.id,
        expenseRequestId: payments.expenseRequestId,
        amount: payments.amount,
      })
      .from(payments)
      .innerJoin(expenseRequests, eq(payments.expenseRequestId, expenseRequests.id))
      .where(eq(expenseRequests.eventId, event.id));

    const eventPaymentIds = eventPayments.map((p) => p.id);
    const eventReversals =
      eventPaymentIds.length > 0
        ? await tx
            .select({
              paymentId: paymentReversals.paymentId,
              amount: paymentReversals.amount,
            })
            .from(paymentReversals)
            .where(inArray(paymentReversals.paymentId, eventPaymentIds))
        : [];

    const reversedByPayment = new Map<string, bigint>();
    for (const rev of eventReversals) {
      const prev = reversedByPayment.get(rev.paymentId) ?? ZERO_CENTS;
      reversedByPayment.set(rev.paymentId, prev + parseDecimalToCents(rev.amount));
    }

    let eventActualNetCents = ZERO_CENTS;
    const netPaidByRequest = new Map<string, bigint>();
    for (const p of eventPayments) {
      const net =
        parseDecimalToCents(p.amount) - (reversedByPayment.get(p.id) ?? ZERO_CENTS);
      const clampedNet = net > ZERO_CENTS ? net : ZERO_CENTS;
      eventActualNetCents += clampedNet;
      netPaidByRequest.set(
        p.expenseRequestId,
        (netPaidByRequest.get(p.expenseRequestId) ?? ZERO_CENTS) + clampedNet
      );
    }

    let eventOpenCommitmentsCents = ZERO_CENTS;
    let itemUsedCents = ZERO_CENTS;
    for (const reqRow of committedRows) {
      const rowApprovedCents = parseDecimalToCents(
        reqRow.approvedAmount ?? reqRow.requestedAmount
      );
      const rowNetPaid = netPaidByRequest.get(reqRow.id) ?? ZERO_CENTS;
      const openCommitment =
        rowApprovedCents > rowNetPaid ? rowApprovedCents - rowNetPaid : ZERO_CENTS;
      eventOpenCommitmentsCents += openCommitment;

      if (locked.budgetItemId && reqRow.budgetItemId === locked.budgetItemId) {
        const effectiveUsed = rowNetPaid > rowApprovedCents ? rowNetPaid : rowApprovedCents;
        itemUsedCents += effectiveUsed;
      }
    }

    const approvedBudgetTotalCents = parseDecimalToCents(activeVersion.snapshotTotal);
    const remainingControlBudgetCents =
      approvedBudgetTotalCents - eventActualNetCents - eventOpenCommitmentsCents;

    if (approveCents > remainingControlBudgetCents) {
      throw new OverBudgetError(
        `Nominal persetujuan (${formatCentsToDecimal(approveCents)}) melebihi sisa anggaran tersedia (${formatCentsToDecimal(remainingControlBudgetCents)}).`
      );
    }

    if (locked.budgetItemId) {
      const [item] = await tx
        .select({ total: budgetItems.total })
        .from(budgetItems)
        .where(
          and(
            eq(budgetItems.id, locked.budgetItemId),
            eq(budgetItems.budgetVersionId, activeVersion.id)
          )
        )
        .limit(1);

      if (!item) {
        throw new BudgetItemNotFoundError();
      }

      const itemRemainingCents = parseDecimalToCents(item.total) - itemUsedCents;
      if (approveCents > itemRemainingCents) {
        throw new OverBudgetError(
          `Nominal persetujuan (${formatCentsToDecimal(approveCents)}) melebihi sisa alokasi pos anggaran (${formatCentsToDecimal(itemRemainingCents)}).`
        );
      }
    }

    const now = new Date();
    const formattedApprovedAmount = formatCentsToDecimal(approveCents);

    const [updated] = await tx
      .update(expenseRequests)
      .set({
        status: "approved",
        approvedAmount: formattedApprovedAmount,
        reviewedBy: userId,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(expenseRequests.id, locked.id))
      .returning();

    if (!updated) {
      throw new ExpenseRequestNotFoundError();
    }

    await recordAuditLog(
      {
        actorId: userId,
        organizationId: event.organizationId,
        action: "expense_request.approved",
        objectType: "expense_request",
        objectId: updated.id,
        requestId,
        beforeState: { status: locked.status, approvedAmount: locked.approvedAmount },
        afterState: {
          status: updated.status,
          approvedAmount: updated.approvedAmount,
          reviewedBy: userId,
        },
      },
      tx
    );

    const nameMap = await resolveUserNames(tx, [updated.requestedBy, updated.reviewedBy]);
    return serializeExpenseRequest(updated, nameMap);
  });
}

export async function rejectExpenseRequest(params: {
  expenseRequest: ActiveExpenseRequestRecord;
  event: ActiveEventRecord;
  userId: string;
  reason: string;
  requestId: string;
}): Promise<ExpenseRequestResponse> {
  if (params.expenseRequest.status !== "submitted") {
    throw new ExpenseRequestStatusError(
      "Hanya pengajuan pengeluaran berstatus 'diajukan' yang dapat ditolak."
    );
  }

  return db.transaction(async (tx) => {
    const locked = await lockExpenseRequestRow(tx, params.expenseRequest.id);

    if (locked.status !== "submitted") {
      throw new ExpenseRequestStatusError(
        "Hanya pengajuan pengeluaran berstatus 'diajukan' yang dapat ditolak."
      );
    }

    const now = new Date();
    const [updated] = await tx
      .update(expenseRequests)
      .set({
        status: "rejected",
        reviewedBy: params.userId,
        reviewedAt: now,
        rejectionReason: params.reason,
        updatedAt: now,
      })
      .where(eq(expenseRequests.id, locked.id))
      .returning();

    if (!updated) {
      throw new ExpenseRequestNotFoundError();
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.event.organizationId,
        action: "expense_request.rejected",
        objectType: "expense_request",
        objectId: updated.id,
        requestId: params.requestId,
        beforeState: { status: locked.status },
        afterState: {
          status: updated.status,
          reviewedBy: params.userId,
          rejectionReason: params.reason,
        },
      },
      tx
    );

    const nameMap = await resolveUserNames(tx, [updated.requestedBy, updated.reviewedBy]);
    return serializeExpenseRequest(updated, nameMap);
  });
}

export async function postExpensePayment(params: {
  expenseRequest: ActiveExpenseRequestRecord;
  event: ActiveEventRecord;
  userId: string;
  input: PostPaymentInput;
  requestId: string;
}): Promise<PostPaymentResult> {
  return db.transaction(async (tx) => {
    // Row lock serializes concurrent payments on the same expense request.
    const locked = await lockExpenseRequestRow(tx, params.expenseRequest.id);

    const [existingByKey] = await tx
      .select()
      .from(payments)
      .where(eq(payments.idempotencyKey, params.input.idempotencyKey))
      .limit(1);

    if (existingByKey) {
      const normalizedInputNotes = params.input.notes ?? null;
      const existingNotes = existingByKey.notes ?? null;
      const isSamePayload =
        existingByKey.expenseRequestId === locked.id &&
        existingByKey.amount === params.input.amount &&
        existingNotes === normalizedInputNotes;

      if (!isSamePayload) {
        throw new IdempotencyConflictError();
      }

      const [reversals, netPaidCents, nameMap] = await Promise.all([
        tx
          .select()
          .from(paymentReversals)
          .where(eq(paymentReversals.paymentId, existingByKey.id))
          .orderBy(asc(paymentReversals.reversedAt), asc(paymentReversals.id)),
        computeRequestNetPaidCents(tx, locked.id),
        resolveUserNames(tx, [existingByKey.postedBy]),
      ]);

      const reversalNames = await resolveUserNames(
        tx,
        reversals.map((r) => r.reversedBy)
      );
      for (const [k, v] of reversalNames) {
        nameMap.set(k, v);
      }

      const approvedCents = parseDecimalToCents(
        locked.approvedAmount ?? locked.requestedAmount
      );
      const remainingCents =
        approvedCents > netPaidCents ? approvedCents - netPaidCents : ZERO_CENTS;

      return {
        statusCode: 200,
        data: {
          ...serializePaymentWithReversals(existingByKey, reversals, nameMap),
          isDuplicateReplay: true,
          requestStatus: locked.status,
          totalPaidNet: formatCentsToDecimal(netPaidCents),
          remainingBalance: formatCentsToDecimal(remainingCents),
        },
      };
    }

    if (locked.status === "paid") {
      throw new ExpenseRequestStatusError("Pengajuan pengeluaran ini sudah lunas.");
    }
    if (locked.status !== "approved" && locked.status !== "partially_paid") {
      throw new ExpenseRequestStatusError(
        "Pembayaran hanya dapat dicatat untuk pengajuan pengeluaran yang sudah disetujui."
      );
    }

    const approvedCents = parseDecimalToCents(
      locked.approvedAmount ?? locked.requestedAmount
    );
    const currentNetPaidCents = await computeRequestNetPaidCents(tx, locked.id);
    const remainingCents =
      approvedCents > currentNetPaidCents
        ? approvedCents - currentNetPaidCents
        : ZERO_CENTS;

    const amountCents = parseDecimalToCents(params.input.amount);
    if (amountCents <= ZERO_CENTS) {
      throw new InvalidAmountError();
    }
    if (amountCents > remainingCents) {
      throw new ExceedsRemainingAmountError(
        `Nominal pembayaran (${formatCentsToDecimal(amountCents)}) melebihi sisa tagihan (${formatCentsToDecimal(remainingCents)}).`
      );
    }

    const now = new Date();
    let insertedPayment: ActivePaymentRecord | undefined;

    try {
      const [created] = await tx
        .insert(payments)
        .values({
          expenseRequestId: locked.id,
          idempotencyKey: params.input.idempotencyKey,
          amount: params.input.amount,
          postedBy: params.userId,
          postedAt: now,
          notes: params.input.notes ?? null,
          isReversed: false,
        })
        .returning();

      insertedPayment = created;
    } catch (error: unknown) {
      if (getPgErrorCode(error) === "23505") {
        throw new IdempotencyConflictError();
      }
      throw error;
    }

    if (!insertedPayment) {
      throw new Error("Gagal mencatat pembayaran.");
    }

    const newNetPaidCents = currentNetPaidCents + amountCents;
    const newRemainingCents =
      approvedCents > newNetPaidCents ? approvedCents - newNetPaidCents : ZERO_CENTS;
    const newStatus: ExpenseRequestStatus =
      newRemainingCents === ZERO_CENTS ? "paid" : "partially_paid";

    await tx
      .update(expenseRequests)
      .set({ status: newStatus, updatedAt: now })
      .where(eq(expenseRequests.id, locked.id));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.event.organizationId,
        action: "payment.posted",
        objectType: "payment",
        objectId: insertedPayment.id,
        requestId: params.requestId,
        beforeState: {
          expenseRequestStatus: locked.status,
          netPaid: formatCentsToDecimal(currentNetPaidCents),
        },
        afterState: {
          expenseRequestId: locked.id,
          idempotencyKey: insertedPayment.idempotencyKey,
          amount: insertedPayment.amount,
          expenseRequestStatus: newStatus,
          netPaid: formatCentsToDecimal(newNetPaidCents),
        },
      },
      tx
    );

    const nameMap = await resolveUserNames(tx, [insertedPayment.postedBy]);
    return {
      statusCode: 201,
      data: {
        ...serializePaymentWithReversals(insertedPayment, [], nameMap),
        isDuplicateReplay: false,
        requestStatus: newStatus,
        totalPaidNet: formatCentsToDecimal(newNetPaidCents),
        remainingBalance: formatCentsToDecimal(newRemainingCents),
      },
    };
  });
}

export async function reverseExpensePayment(params: {
  payment: ActivePaymentRecord;
  expenseRequest: ActiveExpenseRequestRecord;
  event: ActiveEventRecord;
  userId: string;
  amount?: string;
  reason: string;
  requestId: string;
}): Promise<ReversePaymentResult> {
  return db.transaction(async (tx) => {
    // Acquire locks in expense_requests -> payments order to avoid deadlocking with postExpensePayment.
    const lockedRequest = await lockExpenseRequestRow(tx, params.expenseRequest.id);
    const lockedPayment = await lockPaymentRow(tx, params.payment.id);

    const existingReversals = await tx
      .select()
      .from(paymentReversals)
      .where(eq(paymentReversals.paymentId, lockedPayment.id))
      .orderBy(asc(paymentReversals.reversedAt), asc(paymentReversals.id));

    const originalCents = parseDecimalToCents(lockedPayment.amount);
    let alreadyReversedCents = ZERO_CENTS;
    for (const rev of existingReversals) {
      alreadyReversedCents += parseDecimalToCents(rev.amount);
    }

    const remainingReversibleCents =
      originalCents > alreadyReversedCents
        ? originalCents - alreadyReversedCents
        : ZERO_CENTS;

    if (remainingReversibleCents <= ZERO_CENTS) {
      throw new ExceedsReversibleAmountError(
        "Pembayaran ini sudah dibatalkan seluruhnya."
      );
    }

    const reverseCents =
      params.amount !== undefined
        ? parseDecimalToCents(params.amount)
        : remainingReversibleCents;

    if (reverseCents <= ZERO_CENTS) {
      throw new InvalidAmountError();
    }
    if (reverseCents > remainingReversibleCents) {
      throw new ExceedsReversibleAmountError(
        `Nominal pembatalan (${formatCentsToDecimal(reverseCents)}) melebihi sisa nilai yang dapat dibatalkan (${formatCentsToDecimal(remainingReversibleCents)}).`
      );
    }

    const now = new Date();
    const reverseAmountDecimal = formatCentsToDecimal(reverseCents);

    const [createdReversal] = await tx
      .insert(paymentReversals)
      .values({
        paymentId: lockedPayment.id,
        reversedBy: params.userId,
        reversedAt: now,
        amount: reverseAmountDecimal,
        reason: params.reason,
      })
      .returning();

    if (!createdReversal) {
      throw new Error("Gagal mencatat pembatalan pembayaran.");
    }

    const newTotalReversedCents = alreadyReversedCents + reverseCents;
    const isFullyReversed = newTotalReversedCents >= originalCents;

    const [updatedPayment] = await tx
      .update(payments)
      .set({ isReversed: isFullyReversed })
      .where(eq(payments.id, lockedPayment.id))
      .returning();

    const finalPayment = updatedPayment ?? {
      ...lockedPayment,
      isReversed: isFullyReversed,
    };

    const newRequestNetPaidCents = await computeRequestNetPaidCents(tx, lockedRequest.id);
    const approvedCents = parseDecimalToCents(
      lockedRequest.approvedAmount ?? lockedRequest.requestedAmount
    );

    const newRequestStatus: ExpenseRequestStatus =
      newRequestNetPaidCents <= ZERO_CENTS
        ? "approved"
        : newRequestNetPaidCents < approvedCents
          ? "partially_paid"
          : "paid";

    await tx
      .update(expenseRequests)
      .set({ status: newRequestStatus, updatedAt: now })
      .where(eq(expenseRequests.id, lockedRequest.id));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.event.organizationId,
        action: "payment.reversed",
        objectType: "payment_reversal",
        objectId: createdReversal.id,
        requestId: params.requestId,
        beforeState: {
          paymentId: lockedPayment.id,
          isReversed: lockedPayment.isReversed,
          totalReversed: formatCentsToDecimal(alreadyReversedCents),
          expenseRequestStatus: lockedRequest.status,
        },
        afterState: {
          paymentId: lockedPayment.id,
          reversalAmount: reverseAmountDecimal,
          reason: params.reason,
          isReversed: isFullyReversed,
          totalReversed: formatCentsToDecimal(newTotalReversedCents),
          expenseRequestStatus: newRequestStatus,
        },
      },
      tx
    );

    const allReversals = [...existingReversals, createdReversal];
    const nameMap = await resolveUserNames(tx, [
      finalPayment.postedBy,
      ...allReversals.map((r) => r.reversedBy),
    ]);

    const serializedPayment = serializePaymentWithReversals(
      finalPayment,
      allReversals,
      nameMap
    );
    const serializedReversal = serializedPayment.reversals.find(
      (r) => r.id === createdReversal.id
    )!;
    const remainingBalanceCents =
      approvedCents > newRequestNetPaidCents
        ? approvedCents - newRequestNetPaidCents
        : ZERO_CENTS;

    return {
      reversal: serializedReversal,
      payment: serializedPayment,
      requestStatus: newRequestStatus,
      totalPaidNet: formatCentsToDecimal(newRequestNetPaidCents),
      remainingBalance: formatCentsToDecimal(remainingBalanceCents),
    };
  });
}
