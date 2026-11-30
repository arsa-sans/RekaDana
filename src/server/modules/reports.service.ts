import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import type { ActiveEventRecord } from "@/server/authorization";
import { db } from "@/server/db";
import {
  auditLogs,
  budgetItems,
  budgetVersions,
  expenseRequests,
  paymentReversals,
  payments,
  users,
} from "@/server/db/schema";
import {
  formatCentsToDecimal,
  parseDecimalToCents,
} from "@/server/finance/decimal";
import type { PaginationMeta } from "@/server/http/response";

const ZERO_CENTS = BigInt(0);

export type BudgetItemBreakdown = {
  budgetItemId: string;
  name: string;
  category: string | null;
  budgetTotal: string;
  actualNet: string;
  openCommitments: string;
  remaining: string;
};

export type BudgetVsActualReport = {
  eventId: string;
  eventName: string;
  availableFunds: string;
  hasActiveBudget: boolean;
  activeBudgetVersionNumber: number | null;
  approvedBudget: string;
  approvedBudgetTotal: string;
  actualNet: string;
  openCommitments: string;
  remaining: string;
  remainingControlBudget: string;
  itemsBreakdown: BudgetItemBreakdown[];
};

export async function getBudgetVsActualReport(
  event: ActiveEventRecord
): Promise<BudgetVsActualReport> {
  const [approvedVersion] = await db
    .select({
      id: budgetVersions.id,
      versionNumber: budgetVersions.versionNumber,
      snapshotTotal: budgetVersions.snapshotTotal,
    })
    .from(budgetVersions)
    .where(
      and(
        eq(budgetVersions.eventId, event.id),
        eq(budgetVersions.status, "approved")
      )
    )
    .limit(1);

  const versionItems = approvedVersion
    ? await db
        .select({
          id: budgetItems.id,
          name: budgetItems.name,
          category: budgetItems.category,
          total: budgetItems.total,
        })
        .from(budgetItems)
        .where(eq(budgetItems.budgetVersionId, approvedVersion.id))
        .orderBy(budgetItems.createdAt, budgetItems.id)
    : [];

  // Use snapshotTotal so reporting aligns with approveExpenseRequest control limits.
  const approvedBudgetCents = approvedVersion
    ? parseDecimalToCents(approvedVersion.snapshotTotal)
    : ZERO_CENTS;

  const [eventPayments, committedRequests] = await Promise.all([
    db
      .select({
        id: payments.id,
        expenseRequestId: payments.expenseRequestId,
        amount: payments.amount,
        isReversed: payments.isReversed,
        budgetItemId: expenseRequests.budgetItemId,
      })
      .from(payments)
      .innerJoin(expenseRequests, eq(payments.expenseRequestId, expenseRequests.id))
      .where(eq(expenseRequests.eventId, event.id)),
    db
      .select({
        id: expenseRequests.id,
        budgetItemId: expenseRequests.budgetItemId,
        approvedAmount: expenseRequests.approvedAmount,
        requestedAmount: expenseRequests.requestedAmount,
      })
      .from(expenseRequests)
      .where(
        and(
          eq(expenseRequests.eventId, event.id),
          inArray(expenseRequests.status, ["approved", "partially_paid", "paid"])
        )
      ),
  ]);

  const paymentIds = eventPayments.map((p) => p.id);
  const reversalRows =
    paymentIds.length > 0
      ? await db
          .select({
            paymentId: paymentReversals.paymentId,
            amount: paymentReversals.amount,
          })
          .from(paymentReversals)
          .where(inArray(paymentReversals.paymentId, paymentIds))
      : [];

  const reversedByPayment = new Map<string, bigint>();
  for (const rev of reversalRows) {
    const prev = reversedByPayment.get(rev.paymentId) ?? ZERO_CENTS;
    reversedByPayment.set(rev.paymentId, prev + parseDecimalToCents(rev.amount));
  }

  let actualNetCents = ZERO_CENTS;
  const netPaidByRequest = new Map<string, bigint>();
  const actualNetByItem = new Map<string, bigint>();

  for (const p of eventPayments) {
    // Full reversals set isReversed=true and record matching payment_reversals rows;
    // subtract reversals from gross amount without double-excluding isReversed rows.
    const rawNet = p.isReversed
      ? ZERO_CENTS
      : parseDecimalToCents(p.amount) - (reversedByPayment.get(p.id) ?? ZERO_CENTS);
    const clampedNet = rawNet > ZERO_CENTS ? rawNet : ZERO_CENTS;

    actualNetCents += clampedNet;
    netPaidByRequest.set(
      p.expenseRequestId,
      (netPaidByRequest.get(p.expenseRequestId) ?? ZERO_CENTS) + clampedNet
    );
    if (p.budgetItemId) {
      actualNetByItem.set(
        p.budgetItemId,
        (actualNetByItem.get(p.budgetItemId) ?? ZERO_CENTS) + clampedNet
      );
    }
  }

  let openCommitmentsCents = ZERO_CENTS;
  const openCommitmentsByItem = new Map<string, bigint>();

  for (const reqRow of committedRequests) {
    const rowApprovedCents = parseDecimalToCents(
      reqRow.approvedAmount ?? reqRow.requestedAmount
    );
    const rowNetPaid = netPaidByRequest.get(reqRow.id) ?? ZERO_CENTS;
    const openCommitment =
      rowApprovedCents > rowNetPaid ? rowApprovedCents - rowNetPaid : ZERO_CENTS;

    openCommitmentsCents += openCommitment;
    if (reqRow.budgetItemId) {
      openCommitmentsByItem.set(
        reqRow.budgetItemId,
        (openCommitmentsByItem.get(reqRow.budgetItemId) ?? ZERO_CENTS) + openCommitment
      );
    }
  }

  const remainingCents =
    approvedBudgetCents - actualNetCents - openCommitmentsCents;

  const itemsBreakdown: BudgetItemBreakdown[] = versionItems.map((item) => {
    const itemBudgetCents = parseDecimalToCents(item.total);
    const itemActualCents = actualNetByItem.get(item.id) ?? ZERO_CENTS;
    const itemOpenCents = openCommitmentsByItem.get(item.id) ?? ZERO_CENTS;
    const itemRemainingCents = itemBudgetCents - itemActualCents - itemOpenCents;

    return {
      budgetItemId: item.id,
      name: item.name,
      category: item.category,
      budgetTotal: formatCentsToDecimal(itemBudgetCents),
      actualNet: formatCentsToDecimal(itemActualCents),
      openCommitments: formatCentsToDecimal(itemOpenCents),
      remaining: formatCentsToDecimal(itemRemainingCents),
    };
  });

  const formattedApproved = formatCentsToDecimal(approvedBudgetCents);
  const formattedActualNet = formatCentsToDecimal(actualNetCents);
  const formattedOpenCommitments = formatCentsToDecimal(openCommitmentsCents);
  const formattedRemaining = formatCentsToDecimal(remainingCents);
  const formattedAvailableFunds = formatCentsToDecimal(
    parseDecimalToCents(event.availableFunds)
  );

  return {
    eventId: event.id,
    eventName: event.name,
    availableFunds: formattedAvailableFunds,
    hasActiveBudget: Boolean(approvedVersion),
    activeBudgetVersionNumber: approvedVersion?.versionNumber ?? null,
    approvedBudget: formattedApproved,
    approvedBudgetTotal: formattedApproved,
    actualNet: formattedActualNet,
    openCommitments: formattedOpenCommitments,
    remaining: formattedRemaining,
    remainingControlBudget: formattedRemaining,
    itemsBreakdown,
  };
}

export type AuditLogEntry = {
  id: string;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  action: string;
  objectType: string;
  objectId: string;
  requestId: string | null;
  beforeState: unknown;
  afterState: unknown;
  createdAt: Date;
};

type ListAuditLogsInput = {
  organizationId: string;
  eventId: string;
  page: number;
  limit: number;
  offset?: number;
  objectType?: string;
  action?: string;
};

type ListAuditLogsResult = {
  items: AuditLogEntry[];
  pagination: PaginationMeta;
};

function safeJsonParse(raw: string | null): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function listEventAuditLogs(
  input: ListAuditLogsInput
): Promise<ListAuditLogsResult> {
  const { organizationId, eventId, page, limit, offset: inputOffset, objectType, action } = input;
  const offset = inputOffset ?? (page - 1) * limit;
  const resolvedPage =
    inputOffset !== undefined ? Math.floor(inputOffset / limit) + 1 : page;

  const eventIdStatePattern = `%"eventId":"${eventId}"%`;
  const eventScopeFilter = sql`(
    (${auditLogs.objectType} = 'event' AND ${auditLogs.objectId} = ${eventId})
    OR (${auditLogs.objectType} = 'budget_scenario' AND (
      ${auditLogs.objectId} IN (SELECT id::text FROM budget_scenarios WHERE event_id = ${eventId})
      OR ${auditLogs.beforeState} LIKE ${eventIdStatePattern}
      OR ${auditLogs.afterState} LIKE ${eventIdStatePattern}
    ))
    OR (${auditLogs.objectType} = 'budget_scenario_item' AND (
      ${auditLogs.objectId} IN (
        SELECT bsi.id::text FROM budget_scenario_items bsi
        INNER JOIN budget_scenarios bs ON bsi.scenario_id = bs.id
        WHERE bs.event_id = ${eventId}
      )
      OR EXISTS (
        SELECT 1 FROM budget_scenarios bs
        WHERE bs.event_id = ${eventId}
          AND (
            ${auditLogs.beforeState} LIKE '%"scenarioId":"' || bs.id::text || '"%'
            OR ${auditLogs.afterState} LIKE '%"scenarioId":"' || bs.id::text || '"%'
          )
      )
    ))
    OR (${auditLogs.objectType} = 'budget_version' AND ${auditLogs.objectId} IN (
      SELECT id::text FROM budget_versions WHERE event_id = ${eventId}
    ))
    OR (${auditLogs.objectType} = 'expense_request' AND ${auditLogs.objectId} IN (
      SELECT id::text FROM expense_requests WHERE event_id = ${eventId}
    ))
    OR (${auditLogs.objectType} = 'payment' AND ${auditLogs.objectId} IN (
      SELECT p.id::text FROM payments p
      INNER JOIN expense_requests er ON p.expense_request_id = er.id
      WHERE er.event_id = ${eventId}
    ))
    OR (${auditLogs.objectType} = 'payment_reversal' AND ${auditLogs.objectId} IN (
      SELECT pr.id::text FROM payment_reversals pr
      INNER JOIN payments p ON pr.payment_id = p.id
      INNER JOIN expense_requests er ON p.expense_request_id = er.id
      WHERE er.event_id = ${eventId}
    ))
    OR (${auditLogs.objectType} IN ('evidence', 'evidence_file') AND ${auditLogs.objectId} IN (
      SELECT ef.id::text FROM evidence_files ef
      INNER JOIN expense_requests er ON ef.expense_request_id = er.id
      WHERE er.event_id = ${eventId}
    ))
  )`;

  const conditions: SQL[] = [
    eq(auditLogs.organizationId, organizationId),
    eventScopeFilter,
  ];
  if (objectType) {
    conditions.push(eq(auditLogs.objectType, objectType));
  }
  if (action) {
    conditions.push(eq(auditLogs.action, action));
  }
  const whereClause = and(...conditions);

  const [totalResult] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(whereClause);

  const total = totalResult?.total ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

  const rows = await db
    .select({
      id: auditLogs.id,
      actorId: auditLogs.actorId,
      actorName: users.name,
      actorEmail: users.email,
      action: auditLogs.action,
      objectType: auditLogs.objectType,
      objectId: auditLogs.objectId,
      requestId: auditLogs.requestId,
      beforeState: auditLogs.beforeState,
      afterState: auditLogs.afterState,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.actorId, users.id))
    .where(whereClause)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(limit)
    .offset(offset);

  return {
    items: rows.map((r) => ({
      id: r.id,
      actorId: r.actorId,
      actorName: r.actorName ?? null,
      actorEmail: r.actorEmail ?? null,
      action: r.action,
      objectType: r.objectType,
      objectId: r.objectId,
      requestId: r.requestId,
      beforeState: safeJsonParse(r.beforeState),
      afterState: safeJsonParse(r.afterState),
      createdAt: r.createdAt,
    })),
    pagination: {
      page: resolvedPage,
      limit,
      total,
      totalPages,
      hasNext: offset + rows.length < total,
      hasPrev: offset > 0,
    },
  };
}
