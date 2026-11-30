import { and, asc, eq, ne, sql } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type { ActiveBudgetVersionRecord, ActiveEventRecord } from "@/server/authorization";
import { db, type DB } from "@/server/db";
import { budgetItems, budgetVersions, users } from "@/server/db/schema";
import { parseDecimalToCents } from "@/server/finance/decimal";

type DbExecutor = Pick<DB, "select" | "update" | "execute">;

// --- Error classes ---

export class BudgetVersionNotFoundError extends Error {
  constructor() {
    super("Versi anggaran tidak ditemukan.");
    this.name = "BudgetVersionNotFoundError";
  }
}

export class BudgetVersionStatusError extends Error {
  constructor(message = "Status versi anggaran tidak memenuhi syarat untuk tindakan ini.") {
    super(message);
    this.name = "BudgetVersionStatusError";
  }
}

export class SelfApprovalForbiddenError extends Error {
  constructor() {
    super("Anda tidak dapat menyetujui versi anggaran yang Anda ajukan sendiri.");
    this.name = "SelfApprovalForbiddenError";
  }
}

export class SelfRejectionForbiddenError extends Error {
  constructor() {
    super("Anda tidak dapat menolak versi anggaran yang Anda ajukan sendiri.");
    this.name = "SelfRejectionForbiddenError";
  }
}

// --- Types ---

export type BudgetVersionListItem = {
  id: string;
  eventId: string;
  sourceScenarioId: string | null;
  versionNumber: number;
  status: "draft" | "submitted" | "approved" | "rejected";
  snapshotTotal: string;
  snapshotParticipantCount: number;
  snapshotAvailableFunds: string;
  submittedBy: string | null;
  submittedByName: string | null;
  submittedAt: Date | null;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type BudgetItemResponse = {
  id: string;
  budgetVersionId: string;
  name: string;
  category: string | null;
  quantity: string;
  unitCost: string;
  total: string;
  createdAt: Date;
};

export type ItemDiff = {
  name: string;
  category: string | null;
  type: "added" | "removed" | "modified";
  oldQuantity: string | null;
  newQuantity: string | null;
  oldUnitCost: string | null;
  newUnitCost: string | null;
  oldTotal: string | null;
  newTotal: string | null;
  totalDifference: string;
};

export type BudgetComparisonResult = {
  previousVersionId: string;
  previousVersionNumber: number;
  previousSnapshotTotal: string;
  previousParticipantCount: number;
  deltaTotal: string;
  deltaTotalPercentage: string;
  deltaParticipantCount: number;
  addedItemsCount: number;
  removedItemsCount: number;
  modifiedItemsCount: number;
  diffs: ItemDiff[];
};

export type BudgetVersionDetailResponse = {
  version: BudgetVersionListItem;
  items: BudgetItemResponse[];
  comparison: BudgetComparisonResult | null;
};

// --- Helpers ---

function serializeBudgetVersion(
  row: ActiveBudgetVersionRecord,
  submittedByName: string | null,
  reviewedByName: string | null
): BudgetVersionListItem {
  return {
    id: row.id,
    eventId: row.eventId,
    sourceScenarioId: row.sourceScenarioId,
    versionNumber: row.versionNumber,
    status: row.status,
    snapshotTotal: row.snapshotTotal,
    snapshotParticipantCount: row.snapshotParticipantCount,
    snapshotAvailableFunds: row.snapshotAvailableFunds,
    submittedBy: row.submittedBy,
    submittedByName,
    submittedAt: row.submittedAt,
    reviewedBy: row.reviewedBy,
    reviewedByName,
    reviewedAt: row.reviewedAt,
    rejectionReason: row.rejectionReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function serializeBudgetItem(row: typeof budgetItems.$inferSelect): BudgetItemResponse {
  return {
    id: row.id,
    budgetVersionId: row.budgetVersionId,
    name: row.name,
    category: row.category,
    quantity: row.quantity,
    unitCost: row.unitCost,
    total: row.total,
    createdAt: row.createdAt,
  };
}

/** Compute item-level diffs between two snapshots, matched by name+category key. */
function computeItemDiffs(
  prevItems: BudgetItemResponse[],
  currItems: BudgetItemResponse[]
): { diffs: ItemDiff[]; addedCount: number; removedCount: number; modifiedCount: number } {
  const prevMap = new Map<string, BudgetItemResponse>();
  for (const item of prevItems) {
    prevMap.set(`${item.name}::${item.category ?? ""}`, item);
  }

  const currMap = new Map<string, BudgetItemResponse>();
  for (const item of currItems) {
    currMap.set(`${item.name}::${item.category ?? ""}`, item);
  }

  const diffs: ItemDiff[] = [];
  let addedCount = 0;
  let removedCount = 0;
  let modifiedCount = 0;

  for (const [key, curr] of currMap) {
    const prev = prevMap.get(key);
    if (!prev) {
      addedCount++;
      const newTotalCents = parseDecimalToCents(curr.total);
      diffs.push({
        name: curr.name,
        category: curr.category,
        type: "added",
        oldQuantity: null,
        newQuantity: curr.quantity,
        oldUnitCost: null,
        newUnitCost: curr.unitCost,
        oldTotal: null,
        newTotal: curr.total,
        totalDifference: formatSignedDecimal(newTotalCents),
      });
    } else {
      if (curr.quantity !== prev.quantity || curr.unitCost !== prev.unitCost) {
        modifiedCount++;
        const diff = parseDecimalToCents(curr.total) - parseDecimalToCents(prev.total);
        diffs.push({
          name: curr.name,
          category: curr.category,
          type: "modified",
          oldQuantity: prev.quantity,
          newQuantity: curr.quantity,
          oldUnitCost: prev.unitCost,
          newUnitCost: curr.unitCost,
          oldTotal: prev.total,
          newTotal: curr.total,
          totalDifference: formatSignedDecimal(diff),
        });
      }
    }
  }

  for (const [key, prev] of prevMap) {
    if (!currMap.has(key)) {
      removedCount++;
      const removedCents = parseDecimalToCents(prev.total);
      diffs.push({
        name: prev.name,
        category: prev.category,
        type: "removed",
        oldQuantity: prev.quantity,
        newQuantity: null,
        oldUnitCost: prev.unitCost,
        newUnitCost: null,
        oldTotal: prev.total,
        newTotal: null,
        totalDifference: formatSignedDecimal(-removedCents),
      });
    }
  }

  return { diffs, addedCount, removedCount, modifiedCount };
}

/** Format a signed bigint cents value as a decimal string (e.g. "1500000.00" or "-500000.00"). */
function formatSignedDecimal(cents: bigint): string {
  const ZERO = BigInt(0);
  const HUNDRED = BigInt(100);
  const negative = cents < ZERO;
  const abs = negative ? -cents : cents;
  const intPart = abs / HUNDRED;
  const fracPart = abs % HUNDRED;
  const decimal = `${intPart}.${String(fracPart).padStart(2, "0")}`;
  return negative ? `-${decimal}` : decimal;
}

async function fetchVersionItems(
  executor: DbExecutor,
  versionId: string
): Promise<BudgetItemResponse[]> {
  const rows = await executor
    .select()
    .from(budgetItems)
    .where(eq(budgetItems.budgetVersionId, versionId))
    .orderBy(asc(budgetItems.createdAt), asc(budgetItems.id));

  return rows.map(serializeBudgetItem);
}

async function lockBudgetVersionRow(
  executor: DbExecutor,
  versionId: string
): Promise<ActiveBudgetVersionRecord> {
  const result = await executor.execute<{
    id: string;
    event_id: string;
    source_scenario_id: string | null;
    version_number: number;
    status: "draft" | "submitted" | "approved" | "rejected";
    snapshot_total: string;
    snapshot_participant_count: number | null;
    snapshot_available_funds: string;
    submitted_by: string | null;
    submitted_at: Date | null;
    reviewed_by: string | null;
    reviewed_at: Date | null;
    rejection_reason: string | null;
    created_at: Date;
    updated_at: Date;
  }>(sql`
    SELECT id, event_id, source_scenario_id, version_number, status,
           snapshot_total, snapshot_participant_count, snapshot_available_funds,
           submitted_by, submitted_at, reviewed_by, reviewed_at, rejection_reason,
           created_at, updated_at
    FROM budget_versions
    WHERE id = ${versionId}
    FOR UPDATE
  `);

  const row = result.rows[0];
  if (!row) {
    throw new BudgetVersionNotFoundError();
  }

  return {
    id: row.id,
    eventId: row.event_id,
    sourceScenarioId: row.source_scenario_id,
    versionNumber: row.version_number,
    status: row.status,
    snapshotTotal: row.snapshot_total,
    snapshotParticipantCount: row.snapshot_participant_count ?? 0,
    snapshotAvailableFunds: row.snapshot_available_funds,
    submittedBy: row.submitted_by,
    submittedAt: row.submitted_at ? new Date(row.submitted_at) : null,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at ? new Date(row.reviewed_at) : null,
    rejectionReason: row.rejection_reason,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

async function resolveUserNames(
  userIds: (string | null)[]
): Promise<Map<string, string>> {
  const ids = userIds.filter((id): id is string => id !== null);
  if (ids.length === 0) return new Map();

  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(sql`${users.id} = ANY(ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}])`);

  return new Map(rows.map((r) => [r.id, r.name]));
}

// --- Public service functions ---

export async function listEventBudgetVersions(params: {
  event: ActiveEventRecord;
}): Promise<BudgetVersionListItem[]> {
  const rows = await db
    .select({
      version: {
        id: budgetVersions.id,
        eventId: budgetVersions.eventId,
        sourceScenarioId: budgetVersions.sourceScenarioId,
        versionNumber: budgetVersions.versionNumber,
        status: budgetVersions.status,
        snapshotTotal: budgetVersions.snapshotTotal,
        snapshotParticipantCount: budgetVersions.snapshotParticipantCount,
        snapshotAvailableFunds: budgetVersions.snapshotAvailableFunds,
        submittedBy: budgetVersions.submittedBy,
        submittedAt: budgetVersions.submittedAt,
        reviewedBy: budgetVersions.reviewedBy,
        reviewedAt: budgetVersions.reviewedAt,
        rejectionReason: budgetVersions.rejectionReason,
        createdAt: budgetVersions.createdAt,
        updatedAt: budgetVersions.updatedAt,
      },
    })
    .from(budgetVersions)
    .where(eq(budgetVersions.eventId, params.event.id))
    .orderBy(asc(budgetVersions.versionNumber));

  if (rows.length === 0) return [];

  const userIds = rows.flatMap((r) => [r.version.submittedBy, r.version.reviewedBy]);
  const nameMap = await resolveUserNames(userIds);

  return rows.map(({ version }) =>
    serializeBudgetVersion(
      { ...version, snapshotParticipantCount: version.snapshotParticipantCount ?? 0 },
      version.submittedBy ? (nameMap.get(version.submittedBy) ?? null) : null,
      version.reviewedBy ? (nameMap.get(version.reviewedBy) ?? null) : null
    )
  );
}

export async function getBudgetVersionDetail(params: {
  version: ActiveBudgetVersionRecord;
}): Promise<BudgetVersionDetailResponse> {
  const { version } = params;

  const [currentItems, prevVersionRow] = await Promise.all([
    fetchVersionItems(db, version.id),
    db
      .select({
        id: budgetVersions.id,
        versionNumber: budgetVersions.versionNumber,
        snapshotTotal: budgetVersions.snapshotTotal,
        snapshotParticipantCount: budgetVersions.snapshotParticipantCount,
      })
      .from(budgetVersions)
      .where(
        and(
          eq(budgetVersions.eventId, version.eventId),
          eq(budgetVersions.versionNumber, version.versionNumber - 1)
        )
      )
      .limit(1),
  ]);

  const userIds = [version.submittedBy, version.reviewedBy];
  const nameMap = await resolveUserNames(userIds);

  const serializedVersion = serializeBudgetVersion(
    version,
    version.submittedBy ? (nameMap.get(version.submittedBy) ?? null) : null,
    version.reviewedBy ? (nameMap.get(version.reviewedBy) ?? null) : null
  );

  let comparison: BudgetComparisonResult | null = null;

  if (prevVersionRow.length > 0) {
    const prev = prevVersionRow[0]!;
    const prevItems = await fetchVersionItems(db, prev.id);

    if (prevItems.length > 0 || currentItems.length > 0) {
      const { diffs, addedCount, removedCount, modifiedCount } = computeItemDiffs(
        prevItems,
        currentItems
      );

      const currentTotalCents = parseDecimalToCents(version.snapshotTotal);
      const prevTotalCents = parseDecimalToCents(prev.snapshotTotal);
      const deltaCents = currentTotalCents - prevTotalCents;

      let deltaTotalPercentage = "0.00";
      if (prevTotalCents !== BigInt(0)) {
        const pct = (Number(deltaCents) / Number(prevTotalCents)) * 100;
        deltaTotalPercentage = pct.toFixed(2);
      }

      const prevParticipantCount = prev.snapshotParticipantCount ?? 0;

      comparison = {
        previousVersionId: prev.id,
        previousVersionNumber: prev.versionNumber,
        previousSnapshotTotal: prev.snapshotTotal,
        previousParticipantCount: prevParticipantCount,
        deltaTotal: formatSignedDecimal(deltaCents),
        deltaTotalPercentage,
        deltaParticipantCount: version.snapshotParticipantCount - prevParticipantCount,
        addedItemsCount: addedCount,
        removedItemsCount: removedCount,
        modifiedItemsCount: modifiedCount,
        diffs,
      };
    }
  }

  return { version: serializedVersion, items: currentItems, comparison };
}

export async function approveBudgetVersion(params: {
  version: ActiveBudgetVersionRecord;
  event: ActiveEventRecord;
  userId: string;
  requestId: string;
}): Promise<BudgetVersionListItem> {
  const { version, event, userId, requestId } = params;

  // Guard before entering the transaction to fail fast.
  if (version.status !== "submitted") {
    throw new BudgetVersionStatusError(
      "Hanya versi anggaran berstatus 'diajukan' yang dapat disetujui."
    );
  }
  if (version.submittedBy === userId) {
    throw new SelfApprovalForbiddenError();
  }

  return db.transaction(async (tx) => {
    const locked = await lockBudgetVersionRow(tx, version.id);

    // Re-validate inside the transaction in case of concurrent updates.
    if (locked.status !== "submitted") {
      throw new BudgetVersionStatusError(
        "Hanya versi anggaran berstatus 'diajukan' yang dapat disetujui."
      );
    }
    if (locked.submittedBy === userId) {
      throw new SelfApprovalForbiddenError();
    }

    const now = new Date();

    const [updated] = await tx
      .update(budgetVersions)
      .set({ status: "approved", reviewedBy: userId, reviewedAt: now, updatedAt: now })
      .where(eq(budgetVersions.id, locked.id))
      .returning();

    if (!updated) {
      throw new BudgetVersionNotFoundError();
    }

    // Atomically demote any other approved version in the same event back to draft.
    await tx
      .update(budgetVersions)
      .set({ status: "draft", reviewedBy: null, reviewedAt: null, updatedAt: now })
      .where(
        and(
          eq(budgetVersions.eventId, event.id),
          eq(budgetVersions.status, "approved"),
          ne(budgetVersions.id, locked.id)
        )
      );

    await recordAuditLog(
      {
        actorId: userId,
        organizationId: event.organizationId,
        action: "budget_version.approved",
        objectType: "budget_version",
        objectId: updated.id,
        requestId,
        beforeState: { status: locked.status },
        afterState: { status: "approved", reviewedBy: userId },
      },
      tx
    );

    const nameMap = await resolveUserNames([updated.submittedBy, updated.reviewedBy]);

    return serializeBudgetVersion(
      {
        ...updated,
        snapshotParticipantCount: updated.snapshotParticipantCount ?? 0,
      },
      updated.submittedBy ? (nameMap.get(updated.submittedBy) ?? null) : null,
      updated.reviewedBy ? (nameMap.get(updated.reviewedBy) ?? null) : null
    );
  });
}

export async function rejectBudgetVersion(params: {
  version: ActiveBudgetVersionRecord;
  event: ActiveEventRecord;
  userId: string;
  reason: string;
  requestId: string;
}): Promise<BudgetVersionListItem> {
  const { version, event, userId, reason, requestId } = params;

  if (version.status !== "submitted") {
    throw new BudgetVersionStatusError(
      "Hanya versi anggaran berstatus 'diajukan' yang dapat ditolak."
    );
  }
  if (version.submittedBy === userId) {
    throw new SelfRejectionForbiddenError();
  }

  return db.transaction(async (tx) => {
    const locked = await lockBudgetVersionRow(tx, version.id);

    if (locked.status !== "submitted") {
      throw new BudgetVersionStatusError(
        "Hanya versi anggaran berstatus 'diajukan' yang dapat ditolak."
      );
    }
    if (locked.submittedBy === userId) {
      throw new SelfRejectionForbiddenError();
    }

    const now = new Date();

    const [updated] = await tx
      .update(budgetVersions)
      .set({
        status: "rejected",
        reviewedBy: userId,
        reviewedAt: now,
        rejectionReason: reason,
        updatedAt: now,
      })
      .where(eq(budgetVersions.id, locked.id))
      .returning();

    if (!updated) {
      throw new BudgetVersionNotFoundError();
    }

    await recordAuditLog(
      {
        actorId: userId,
        organizationId: event.organizationId,
        action: "budget_version.rejected",
        objectType: "budget_version",
        objectId: updated.id,
        requestId,
        beforeState: { status: locked.status },
        afterState: { status: "rejected", reviewedBy: userId, rejectionReason: reason },
      },
      tx
    );

    const nameMap = await resolveUserNames([updated.submittedBy, updated.reviewedBy]);

    return serializeBudgetVersion(
      {
        ...updated,
        snapshotParticipantCount: updated.snapshotParticipantCount ?? 0,
      },
      updated.submittedBy ? (nameMap.get(updated.submittedBy) ?? null) : null,
      updated.reviewedBy ? (nameMap.get(updated.reviewedBy) ?? null) : null
    );
  });
}
