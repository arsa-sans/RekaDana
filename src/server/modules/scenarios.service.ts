import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type { ActiveEventRecord, ActiveScenarioRecord } from "@/server/authorization";
import { db, type DB } from "@/server/db";
import {
  budgetItems,
  budgetScenarioItems,
  budgetScenarios,
  budgetVersions,
  events,
} from "@/server/db/schema";
import {
  divideCentsByCount,
  formatCentsToDecimal,
  multiplyScale2ToCents,
  parseDecimalToCents,
} from "@/server/finance/decimal";
import type {
  CreateScenarioInput,
  CreateScenarioItemInput,
  UpdateScenarioInput,
  UpdateScenarioItemInput,
} from "@/server/validation/scenarios";

const MAX_ACTIVE_SCENARIOS_PER_EVENT = 3;
const ZERO_CENTS = BigInt(0);

type DbExecutor = Pick<DB, "select" | "insert" | "update" | "delete" | "execute">;

export class ScenarioNotFoundError extends Error {
  constructor() {
    super("Skenario anggaran tidak ditemukan.");
    this.name = "ScenarioNotFoundError";
  }
}

export class ScenarioItemNotFoundError extends Error {
  constructor() {
    super("Item skenario tidak ditemukan.");
    this.name = "ScenarioItemNotFoundError";
  }
}

export class ScenarioImmutableError extends Error {
  constructor(message = "Skenario yang sudah diajukan bersifat permanen dan tidak dapat diubah.") {
    super(message);
    this.name = "ScenarioImmutableError";
  }
}

export class ScenarioArchivedError extends Error {
  constructor(message = "Skenario yang sudah diarsipkan tidak dapat diubah.") {
    super(message);
    this.name = "ScenarioArchivedError";
  }
}

export class ScenarioDeficitError extends Error {
  constructor() {
    super("Skenario defisit tidak dapat diajukan. Total estimasi anggaran melebihi dana yang tersedia.");
    this.name = "ScenarioDeficitError";
  }
}

export class MaxActiveScenariosError extends Error {
  constructor() {
    super("Maksimal 3 skenario aktif per kegiatan. Arsipkan skenario lain terlebih dahulu.");
    this.name = "MaxActiveScenariosError";
  }
}

export type ScenarioItemResponse = {
  id: string;
  scenarioId: string;
  name: string;
  category: string | null;
  priority: string;
  quantity: string;
  estimatedUnitCost: string;
  itemTotal: string;
  isIncluded: boolean;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type ScenarioResponse = {
  id: string;
  eventId: string;
  name: string;
  description: string | null;
  isArchived: boolean;
  isSubmitted: boolean;
  participantCount: number;
  availableFunds: string;
  scenarioTotal: string;
  costPerParticipant: string | null;
  fundGap: string;
  isDeficit: boolean;
  unfundedItemsCount: number;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  items: ScenarioItemResponse[];
};

export type SubmittedBudgetVersionResponse = {
  scenarioId: string;
  budgetVersion: {
    id: string;
    eventId: string;
    sourceScenarioId: string | null;
    versionNumber: number;
    status: "draft" | "submitted" | "approved" | "rejected";
    snapshotTotal: string;
    snapshotParticipantCount: number;
    snapshotAvailableFunds: string;
    submittedBy: string | null;
    submittedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
  };
  items: {
    id: string;
    budgetVersionId: string;
    name: string;
    category: string | null;
    quantity: string;
    unitCost: string;
    total: string;
    createdAt: Date;
  }[];
};

type RawScenarioItem = typeof budgetScenarioItems.$inferSelect;

function serializeScenarioItem(row: RawScenarioItem): ScenarioItemResponse & { itemTotalCents: bigint } {
  const qtyCents = parseDecimalToCents(row.quantity);
  const unitCostCents = parseDecimalToCents(row.estimatedUnitCost);
  const itemTotalCents = multiplyScale2ToCents(qtyCents, unitCostCents);

  return {
    id: row.id,
    scenarioId: row.scenarioId,
    name: row.name,
    category: row.category,
    priority: row.priority ?? "normal",
    quantity: row.quantity,
    estimatedUnitCost: row.estimatedUnitCost,
    itemTotal: formatCentsToDecimal(itemTotalCents),
    isIncluded: row.isIncluded,
    notes: row.notes,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    itemTotalCents,
  };
}

function stripInternalTotal(
  item: ScenarioItemResponse & { itemTotalCents: bigint }
): ScenarioItemResponse {
  const { itemTotalCents: _, ...publicItem } = item;
  return publicItem;
}

function computeScenarioSummary(params: {
  scenario: ActiveScenarioRecord;
  event: ActiveEventRecord;
  rawItems: RawScenarioItem[];
  isSubmitted: boolean;
}): ScenarioResponse {
  const serializedItems = params.rawItems.map(serializeScenarioItem);
  const availableFundsCents = parseDecimalToCents(params.event.availableFunds);

  let scenarioTotalCents = ZERO_CENTS;
  for (const item of serializedItems) {
    if (item.isIncluded) {
      scenarioTotalCents += item.itemTotalCents;
    }
  }

  // Track required items against available funds so excluded or overflowing critical needs are visible.
  let remainingRequiredFundsCents = availableFundsCents;
  let unfundedItemsCount = 0;
  for (const item of serializedItems) {
    if (item.priority !== "required") {
      continue;
    }
    if (!item.isIncluded) {
      unfundedItemsCount += 1;
      continue;
    }
    if (item.itemTotalCents <= remainingRequiredFundsCents) {
      remainingRequiredFundsCents -= item.itemTotalCents;
    } else {
      unfundedItemsCount += 1;
    }
  }

  const effectiveParticipantCount =
    params.scenario.participantCount ?? params.event.participantCount ?? 0;
  const fundGapCents = availableFundsCents - scenarioTotalCents;

  return {
    id: params.scenario.id,
    eventId: params.scenario.eventId,
    name: params.scenario.name,
    description: params.scenario.description,
    isArchived: params.scenario.isArchived,
    isSubmitted: params.isSubmitted,
    participantCount: effectiveParticipantCount,
    availableFunds: formatCentsToDecimal(availableFundsCents),
    scenarioTotal: formatCentsToDecimal(scenarioTotalCents),
    costPerParticipant: divideCentsByCount(scenarioTotalCents, effectiveParticipantCount),
    fundGap: formatCentsToDecimal(fundGapCents),
    isDeficit: fundGapCents < ZERO_CENTS,
    unfundedItemsCount,
    createdBy: params.scenario.createdBy,
    createdAt: params.scenario.createdAt,
    updatedAt: params.scenario.updatedAt,
    items: serializedItems.map(stripInternalTotal),
  };
}

async function lockEventRow(executor: DbExecutor, eventId: string): Promise<ActiveEventRecord> {
  const result = await executor.execute<{
    id: string;
    organization_id: string;
    name: string;
    description: string | null;
    participant_count: number | null;
    available_funds: string;
    is_active: boolean;
    created_by: string;
    created_at: Date;
    updated_at: Date;
  }>(sql`
    SELECT id, organization_id, name, description, participant_count, available_funds,
           is_active, created_by, created_at, updated_at
    FROM events
    WHERE id = ${eventId} AND is_active = true
    FOR UPDATE
  `);

  const row = result.rows[0];
  if (!row) {
    throw new ScenarioNotFoundError();
  }

  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    description: row.description,
    participantCount: row.participant_count ?? 0,
    availableFunds: row.available_funds,
    isActive: row.is_active,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

async function lockScenarioRow(executor: DbExecutor, scenarioId: string): Promise<ActiveScenarioRecord> {
  const result = await executor.execute<{
    id: string;
    event_id: string;
    name: string;
    description: string | null;
    is_archived: boolean;
    participant_count: number | null;
    created_by: string;
    created_at: Date;
    updated_at: Date;
  }>(sql`
    SELECT id, event_id, name, description, is_archived, participant_count,
           created_by, created_at, updated_at
    FROM budget_scenarios
    WHERE id = ${scenarioId}
    FOR UPDATE
  `);

  const row = result.rows[0];
  if (!row) {
    throw new ScenarioNotFoundError();
  }

  return {
    id: row.id,
    eventId: row.event_id,
    name: row.name,
    description: row.description,
    isArchived: row.is_archived,
    participantCount: row.participant_count,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

async function hasSubmittedVersion(executor: DbExecutor, scenarioId: string): Promise<boolean> {
  const [version] = await executor
    .select({ id: budgetVersions.id })
    .from(budgetVersions)
    .where(eq(budgetVersions.sourceScenarioId, scenarioId))
    .limit(1);

  return Boolean(version);
}

async function countActiveScenarios(executor: DbExecutor, eventId: string): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(budgetScenarios)
    .where(and(eq(budgetScenarios.eventId, eventId), eq(budgetScenarios.isArchived, false)));

  return row?.count ?? 0;
}

async function fetchScenarioItems(
  executor: DbExecutor,
  scenarioId: string
): Promise<RawScenarioItem[]> {
  return executor
    .select()
    .from(budgetScenarioItems)
    .where(eq(budgetScenarioItems.scenarioId, scenarioId))
    .orderBy(asc(budgetScenarioItems.createdAt), asc(budgetScenarioItems.id));
}

export async function listEventBudgetScenarios(params: {
  event: ActiveEventRecord;
  includeArchived?: boolean;
}): Promise<ScenarioResponse[]> {
  const conditions = [eq(budgetScenarios.eventId, params.event.id)];
  if (!params.includeArchived) {
    conditions.push(eq(budgetScenarios.isArchived, false));
  }

  const scenarioRows = await db
    .select()
    .from(budgetScenarios)
    .where(and(...conditions))
    .orderBy(asc(budgetScenarios.createdAt), asc(budgetScenarios.id));

  if (scenarioRows.length === 0) {
    return [];
  }

  const scenarioIds = scenarioRows.map((row) => row.id);

  const [itemRows, versionRows] = await Promise.all([
    db
      .select()
      .from(budgetScenarioItems)
      .where(inArray(budgetScenarioItems.scenarioId, scenarioIds))
      .orderBy(asc(budgetScenarioItems.createdAt), asc(budgetScenarioItems.id)),
    db
      .select({ sourceScenarioId: budgetVersions.sourceScenarioId })
      .from(budgetVersions)
      .where(inArray(budgetVersions.sourceScenarioId, scenarioIds)),
  ]);

  const itemsByScenario = new Map<string, RawScenarioItem[]>();
  for (const item of itemRows) {
    const group = itemsByScenario.get(item.scenarioId);
    if (group) {
      group.push(item);
    } else {
      itemsByScenario.set(item.scenarioId, [item]);
    }
  }

  const submittedIds = new Set<string>();
  for (const version of versionRows) {
    if (version.sourceScenarioId) {
      submittedIds.add(version.sourceScenarioId);
    }
  }

  return scenarioRows.map((scenario) =>
    computeScenarioSummary({
      scenario,
      event: params.event,
      rawItems: itemsByScenario.get(scenario.id) ?? [],
      isSubmitted: submittedIds.has(scenario.id),
    })
  );
}

export async function getBudgetScenarioDetail(params: {
  scenario: ActiveScenarioRecord;
  event: ActiveEventRecord;
}): Promise<ScenarioResponse> {
  const [rawItems, isSubmitted] = await Promise.all([
    fetchScenarioItems(db, params.scenario.id),
    hasSubmittedVersion(db, params.scenario.id),
  ]);

  return computeScenarioSummary({
    scenario: params.scenario,
    event: params.event,
    rawItems,
    isSubmitted,
  });
}

export async function createBudgetScenario(params: {
  event: ActiveEventRecord;
  userId: string;
  input: CreateScenarioInput;
  requestId: string;
}): Promise<ScenarioResponse> {
  return db.transaction(async (tx) => {
    const lockedEvent = await lockEventRow(tx, params.event.id);
    const activeCount = await countActiveScenarios(tx, lockedEvent.id);

    if (activeCount >= MAX_ACTIVE_SCENARIOS_PER_EVENT) {
      throw new MaxActiveScenariosError();
    }

    const resolvedParticipants =
      params.input.participantCount === undefined || params.input.participantCount === null
        ? lockedEvent.participantCount
        : params.input.participantCount;

    const [created] = await tx
      .insert(budgetScenarios)
      .values({
        eventId: lockedEvent.id,
        name: params.input.name,
        description: params.input.description ?? null,
        participantCount: resolvedParticipants,
        isArchived: false,
        createdBy: params.userId,
      })
      .returning();

    if (!created) {
      throw new Error("Gagal membuat skenario anggaran baru.");
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: lockedEvent.organizationId,
        action: "budget_scenario.created",
        objectType: "budget_scenario",
        objectId: created.id,
        requestId: params.requestId,
        afterState: {
          eventId: created.eventId,
          name: created.name,
          participantCount: created.participantCount,
        },
      },
      tx
    );

    return computeScenarioSummary({
      scenario: created,
      event: lockedEvent,
      rawItems: [],
      isSubmitted: false,
    });
  });
}

export async function updateBudgetScenario(params: {
  scenario: ActiveScenarioRecord;
  event: ActiveEventRecord;
  userId: string;
  input: UpdateScenarioInput;
  requestId: string;
}): Promise<ScenarioResponse> {
  return db.transaction(async (tx) => {
    const lockedEvent = await lockEventRow(tx, params.event.id);
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);
    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);

    const hasMetadataChanges =
      params.input.name !== undefined ||
      params.input.description !== undefined ||
      params.input.participantCount !== undefined;

    if (isSubmitted && hasMetadataChanges) {
      throw new ScenarioImmutableError();
    }

    if (lockedScenario.isArchived && hasMetadataChanges && params.input.isArchived !== false) {
      throw new ScenarioArchivedError();
    }

    if (lockedScenario.isArchived && params.input.isArchived === false) {
      const activeCount = await countActiveScenarios(tx, lockedEvent.id);
      if (activeCount >= MAX_ACTIVE_SCENARIOS_PER_EVENT) {
        throw new MaxActiveScenariosError();
      }
    }

    const updates: Partial<typeof budgetScenarios.$inferInsert> = {
      updatedAt: new Date(),
    };

    if (params.input.name !== undefined) {
      updates.name = params.input.name;
    }
    if (params.input.description !== undefined) {
      updates.description = params.input.description;
    }
    if (params.input.participantCount !== undefined) {
      updates.participantCount = params.input.participantCount;
    }
    if (params.input.isArchived !== undefined) {
      updates.isArchived = params.input.isArchived;
    }

    const [updated] = await tx
      .update(budgetScenarios)
      .set(updates)
      .where(eq(budgetScenarios.id, lockedScenario.id))
      .returning();

    if (!updated) {
      throw new ScenarioNotFoundError();
    }

    let action = "budget_scenario.updated";
    if (params.input.isArchived === true && !lockedScenario.isArchived) {
      action = "budget_scenario.archived";
    } else if (params.input.isArchived === false && lockedScenario.isArchived) {
      action = "budget_scenario.unarchived";
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: lockedEvent.organizationId,
        action,
        objectType: "budget_scenario",
        objectId: updated.id,
        requestId: params.requestId,
        beforeState: {
          name: lockedScenario.name,
          description: lockedScenario.description,
          participantCount: lockedScenario.participantCount,
          isArchived: lockedScenario.isArchived,
        },
        afterState: {
          name: updated.name,
          description: updated.description,
          participantCount: updated.participantCount,
          isArchived: updated.isArchived,
        },
      },
      tx
    );

    const rawItems = await fetchScenarioItems(tx, updated.id);
    return computeScenarioSummary({
      scenario: updated,
      event: lockedEvent,
      rawItems,
      isSubmitted,
    });
  });
}

export async function deleteBudgetScenario(params: {
  scenario: ActiveScenarioRecord;
  event: ActiveEventRecord;
  userId: string;
  requestId: string;
}): Promise<{ id: string; deleted: true }> {
  return db.transaction(async (tx) => {
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);
    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);

    if (isSubmitted) {
      throw new ScenarioImmutableError("Skenario yang sudah diajukan tidak dapat dihapus.");
    }

    const [deleted] = await tx
      .delete(budgetScenarios)
      .where(eq(budgetScenarios.id, lockedScenario.id))
      .returning({ id: budgetScenarios.id });

    if (!deleted) {
      throw new ScenarioNotFoundError();
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.event.organizationId,
        action: "budget_scenario.deleted",
        objectType: "budget_scenario",
        objectId: deleted.id,
        requestId: params.requestId,
        beforeState: {
          eventId: lockedScenario.eventId,
          name: lockedScenario.name,
          participantCount: lockedScenario.participantCount,
        },
      },
      tx
    );

    return { id: deleted.id, deleted: true };
  });
}

export async function listScenarioItems(scenarioId: string): Promise<ScenarioItemResponse[]> {
  const rows = await fetchScenarioItems(db, scenarioId);
  return rows.map((row) => stripInternalTotal(serializeScenarioItem(row)));
}

export async function addScenarioItem(params: {
  scenario: ActiveScenarioRecord;
  organizationId: string;
  userId: string;
  input: CreateScenarioItemInput;
  requestId: string;
}): Promise<ScenarioItemResponse> {
  return db.transaction(async (tx) => {
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);
    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);

    if (isSubmitted) {
      throw new ScenarioImmutableError(
        "Skenario yang sudah diajukan bersifat permanen dan item tidak dapat ditambah."
      );
    }

    if (lockedScenario.isArchived) {
      throw new ScenarioArchivedError(
        "Skenario yang sudah diarsipkan tidak dapat ditambah itemnya."
      );
    }

    const now = new Date();
    const [created] = await tx
      .insert(budgetScenarioItems)
      .values({
        scenarioId: lockedScenario.id,
        name: params.input.name,
        category: params.input.category ?? null,
        priority: params.input.priority,
        quantity: params.input.quantity,
        estimatedUnitCost: params.input.estimatedUnitCost,
        isIncluded: params.input.isIncluded,
        notes: params.input.notes ?? null,
      })
      .returning();

    if (!created) {
      throw new Error("Gagal menambahkan item skenario.");
    }

    await tx
      .update(budgetScenarios)
      .set({ updatedAt: now })
      .where(eq(budgetScenarios.id, lockedScenario.id));

    const serialized = stripInternalTotal(serializeScenarioItem(created));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.organizationId,
        action: "budget_scenario_item.created",
        objectType: "budget_scenario_item",
        objectId: serialized.id,
        requestId: params.requestId,
        afterState: {
          scenarioId: serialized.scenarioId,
          name: serialized.name,
          quantity: serialized.quantity,
          estimatedUnitCost: serialized.estimatedUnitCost,
          itemTotal: serialized.itemTotal,
          isIncluded: serialized.isIncluded,
        },
      },
      tx
    );

    return serialized;
  });
}

export async function updateScenarioItem(params: {
  scenario: ActiveScenarioRecord;
  organizationId: string;
  itemId: string;
  userId: string;
  input: UpdateScenarioItemInput;
  requestId: string;
}): Promise<ScenarioItemResponse> {
  return db.transaction(async (tx) => {
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);
    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);

    if (isSubmitted) {
      throw new ScenarioImmutableError(
        "Skenario yang sudah diajukan bersifat permanen dan item tidak dapat diubah."
      );
    }

    if (lockedScenario.isArchived) {
      throw new ScenarioArchivedError("Skenario yang sudah diarsipkan tidak dapat diubah.");
    }

    const [existing] = await tx
      .select()
      .from(budgetScenarioItems)
      .where(
        and(
          eq(budgetScenarioItems.id, params.itemId),
          eq(budgetScenarioItems.scenarioId, lockedScenario.id)
        )
      )
      .limit(1);

    if (!existing) {
      throw new ScenarioItemNotFoundError();
    }

    const now = new Date();
    const updates: Partial<typeof budgetScenarioItems.$inferInsert> = {
      updatedAt: now,
    };

    if (params.input.name !== undefined) {
      updates.name = params.input.name;
    }
    if (params.input.category !== undefined) {
      updates.category = params.input.category;
    }
    if (params.input.priority !== undefined) {
      updates.priority = params.input.priority;
    }
    if (params.input.quantity !== undefined) {
      updates.quantity = params.input.quantity;
    }
    if (params.input.estimatedUnitCost !== undefined) {
      updates.estimatedUnitCost = params.input.estimatedUnitCost;
    }
    if (params.input.isIncluded !== undefined) {
      updates.isIncluded = params.input.isIncluded;
    }
    if (params.input.notes !== undefined) {
      updates.notes = params.input.notes;
    }

    const [updated] = await tx
      .update(budgetScenarioItems)
      .set(updates)
      .where(
        and(
          eq(budgetScenarioItems.id, existing.id),
          eq(budgetScenarioItems.scenarioId, lockedScenario.id)
        )
      )
      .returning();

    if (!updated) {
      throw new ScenarioItemNotFoundError();
    }

    await tx
      .update(budgetScenarios)
      .set({ updatedAt: now })
      .where(eq(budgetScenarios.id, lockedScenario.id));

    const beforeSerialized = stripInternalTotal(serializeScenarioItem(existing));
    const afterSerialized = stripInternalTotal(serializeScenarioItem(updated));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.organizationId,
        action: "budget_scenario_item.updated",
        objectType: "budget_scenario_item",
        objectId: afterSerialized.id,
        requestId: params.requestId,
        beforeState: {
          name: beforeSerialized.name,
          quantity: beforeSerialized.quantity,
          estimatedUnitCost: beforeSerialized.estimatedUnitCost,
          itemTotal: beforeSerialized.itemTotal,
          isIncluded: beforeSerialized.isIncluded,
        },
        afterState: {
          name: afterSerialized.name,
          quantity: afterSerialized.quantity,
          estimatedUnitCost: afterSerialized.estimatedUnitCost,
          itemTotal: afterSerialized.itemTotal,
          isIncluded: afterSerialized.isIncluded,
        },
      },
      tx
    );

    return afterSerialized;
  });
}

export async function deleteScenarioItem(params: {
  scenario: ActiveScenarioRecord;
  organizationId: string;
  itemId: string;
  userId: string;
  requestId: string;
}): Promise<{ id: string; scenarioId: string; deleted: true }> {
  return db.transaction(async (tx) => {
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);
    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);

    if (isSubmitted) {
      throw new ScenarioImmutableError(
        "Skenario yang sudah diajukan bersifat permanen dan item tidak dapat dihapus."
      );
    }

    if (lockedScenario.isArchived) {
      throw new ScenarioArchivedError("Skenario yang sudah diarsipkan tidak dapat diubah.");
    }

    const [deleted] = await tx
      .delete(budgetScenarioItems)
      .where(
        and(
          eq(budgetScenarioItems.id, params.itemId),
          eq(budgetScenarioItems.scenarioId, lockedScenario.id)
        )
      )
      .returning();

    if (!deleted) {
      throw new ScenarioItemNotFoundError();
    }

    await tx
      .update(budgetScenarios)
      .set({ updatedAt: new Date() })
      .where(eq(budgetScenarios.id, lockedScenario.id));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.organizationId,
        action: "budget_scenario_item.deleted",
        objectType: "budget_scenario_item",
        objectId: deleted.id,
        requestId: params.requestId,
        beforeState: {
          scenarioId: deleted.scenarioId,
          name: deleted.name,
          quantity: deleted.quantity,
          estimatedUnitCost: deleted.estimatedUnitCost,
        },
      },
      tx
    );

    return {
      id: deleted.id,
      scenarioId: lockedScenario.id,
      deleted: true,
    };
  });
}

export async function submitBudgetScenario(params: {
  scenario: ActiveScenarioRecord;
  event: ActiveEventRecord;
  userId: string;
  requestId: string;
}): Promise<SubmittedBudgetVersionResponse> {
  return db.transaction(async (tx) => {
    // Lock parent event before scenario to keep lock order consistent and serialize version numbering.
    const lockedEvent = await lockEventRow(tx, params.event.id);
    const lockedScenario = await lockScenarioRow(tx, params.scenario.id);

    const isSubmitted = await hasSubmittedVersion(tx, lockedScenario.id);
    if (isSubmitted) {
      throw new ScenarioImmutableError(
        "Skenario ini sudah pernah diajukan dan bersifat permanen."
      );
    }

    if (lockedScenario.isArchived) {
      throw new ScenarioArchivedError("Skenario yang sudah diarsipkan tidak dapat diajukan.");
    }

    const rawItems = await fetchScenarioItems(tx, lockedScenario.id);
    const includedSerialized = rawItems
      .filter((item) => item.isIncluded)
      .map(serializeScenarioItem);

    let snapshotTotalCents = ZERO_CENTS;
    for (const item of includedSerialized) {
      snapshotTotalCents += item.itemTotalCents;
    }

    const availableFundsCents = parseDecimalToCents(lockedEvent.availableFunds);
    if (snapshotTotalCents > availableFundsCents) {
      throw new ScenarioDeficitError();
    }

    const [versionRow] = await tx
      .select({
        maxVersion: sql<number>`COALESCE(MAX(${budgetVersions.versionNumber}), 0)`,
      })
      .from(budgetVersions)
      .where(eq(budgetVersions.eventId, lockedEvent.id));

    const nextVersionNumber = (versionRow?.maxVersion ?? 0) + 1;
    const now = new Date();
    const snapshotParticipantCount =
      lockedScenario.participantCount ?? lockedEvent.participantCount ?? 0;

    const [createdVersion] = await tx
      .insert(budgetVersions)
      .values({
        eventId: lockedEvent.id,
        sourceScenarioId: lockedScenario.id,
        versionNumber: nextVersionNumber,
        status: "submitted",
        snapshotTotal: formatCentsToDecimal(snapshotTotalCents),
        snapshotParticipantCount,
        snapshotAvailableFunds: formatCentsToDecimal(availableFundsCents),
        submittedBy: params.userId,
        submittedAt: now,
      })
      .returning();

    if (!createdVersion) {
      throw new Error("Gagal membuat versi anggaran dari skenario.");
    }

    const insertedBudgetItems =
      includedSerialized.length > 0
        ? await tx
            .insert(budgetItems)
            .values(
              includedSerialized.map((item) => ({
                budgetVersionId: createdVersion.id,
                name: item.name,
                category: item.category,
                quantity: item.quantity,
                unitCost: item.estimatedUnitCost,
                total: item.itemTotal,
              }))
            )
            .returning()
        : [];

    await tx
      .update(budgetScenarios)
      .set({ updatedAt: now })
      .where(eq(budgetScenarios.id, lockedScenario.id));

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: lockedEvent.organizationId,
        action: "budget_scenario.submitted",
        objectType: "budget_version",
        objectId: createdVersion.id,
        requestId: params.requestId,
        afterState: {
          sourceScenarioId: lockedScenario.id,
          eventId: lockedEvent.id,
          versionNumber: createdVersion.versionNumber,
          status: createdVersion.status,
          snapshotTotal: createdVersion.snapshotTotal,
          itemCount: insertedBudgetItems.length,
        },
      },
      tx
    );

    return {
      scenarioId: lockedScenario.id,
      budgetVersion: {
        id: createdVersion.id,
        eventId: createdVersion.eventId,
        sourceScenarioId: createdVersion.sourceScenarioId,
        versionNumber: createdVersion.versionNumber,
        status: createdVersion.status,
        snapshotTotal: createdVersion.snapshotTotal,
        snapshotParticipantCount: createdVersion.snapshotParticipantCount ?? 0,
        snapshotAvailableFunds: createdVersion.snapshotAvailableFunds,
        submittedBy: createdVersion.submittedBy,
        submittedAt: createdVersion.submittedAt,
        createdAt: createdVersion.createdAt,
        updatedAt: createdVersion.updatedAt,
      },
      items: insertedBudgetItems.map((item) => ({
        id: item.id,
        budgetVersionId: item.budgetVersionId,
        name: item.name,
        category: item.category,
        quantity: item.quantity,
        unitCost: item.unitCost,
        total: item.total,
        createdAt: item.createdAt,
      })),
    };
  });
}
