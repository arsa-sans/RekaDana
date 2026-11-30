import { and, desc, eq } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type {
  ActiveEventRecord,
  MembershipRole,
} from "@/server/authorization";
import { db } from "@/server/db";
import { events } from "@/server/db/schema";
import type {
  CreateEventInput,
  UpdateEventInput,
} from "@/server/validation/organizations";

export type EventResponse = {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  participantCount: number;
  availableFunds: string;
  status: "active" | "inactive";
  isActive: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
  userRole?: MembershipRole;
};

export function serializeEvent(
  event: ActiveEventRecord,
  userRole?: MembershipRole
): EventResponse {
  return {
    id: event.id,
    organizationId: event.organizationId,
    name: event.name,
    description: event.description,
    participantCount: event.participantCount,
    availableFunds: event.availableFunds,
    status: event.isActive ? "active" : "inactive",
    isActive: event.isActive,
    createdBy: event.createdBy,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    ...(userRole ? { userRole } : {}),
  };
}

export async function listOrganizationEvents(
  organizationId: string
): Promise<EventResponse[]> {
  const rows = await db
    .select({
      id: events.id,
      organizationId: events.organizationId,
      name: events.name,
      description: events.description,
      participantCount: events.participantCount,
      availableFunds: events.availableFunds,
      isActive: events.isActive,
      createdBy: events.createdBy,
      createdAt: events.createdAt,
      updatedAt: events.updatedAt,
    })
    .from(events)
    .where(and(eq(events.organizationId, organizationId), eq(events.isActive, true)))
    .orderBy(desc(events.createdAt));

  return rows.map((row) =>
    serializeEvent({
      ...row,
      participantCount: row.participantCount ?? 0,
    })
  );
}

export async function createOrganizationEvent(params: {
  organizationId: string;
  userId: string;
  input: CreateEventInput;
  requestId: string;
}): Promise<EventResponse> {
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(events)
      .values({
        organizationId: params.organizationId,
        name: params.input.name,
        description: params.input.description,
        participantCount: params.input.participantCount,
        availableFunds: params.input.availableFunds,
        createdBy: params.userId,
        isActive: true,
      })
      .returning({
        id: events.id,
        organizationId: events.organizationId,
        name: events.name,
        description: events.description,
        participantCount: events.participantCount,
        availableFunds: events.availableFunds,
        isActive: events.isActive,
        createdBy: events.createdBy,
        createdAt: events.createdAt,
        updatedAt: events.updatedAt,
      });

    if (!created) {
      throw new Error("Gagal membuat kegiatan baru.");
    }

    const record: ActiveEventRecord = {
      ...created,
      participantCount: created.participantCount ?? 0,
    };

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: params.organizationId,
        action: "event.created",
        objectType: "event",
        objectId: record.id,
        requestId: params.requestId,
        afterState: {
          name: record.name,
          description: record.description,
          participantCount: record.participantCount,
          availableFunds: record.availableFunds,
        },
      },
      tx
    );

    return serializeEvent(record);
  });
}

export async function updateEvent(params: {
  event: ActiveEventRecord;
  userId: string;
  input: UpdateEventInput;
  requestId: string;
}): Promise<EventResponse | null> {
  return db.transaction(async (tx) => {
    const updates: Partial<typeof events.$inferInsert> = {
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
    if (params.input.availableFunds !== undefined) {
      updates.availableFunds = params.input.availableFunds;
    }
    if (params.input.isActive !== undefined) {
      updates.isActive = params.input.isActive;
    }

    const [updated] = await tx
      .update(events)
      .set(updates)
      .where(and(eq(events.id, params.event.id), eq(events.isActive, true)))
      .returning({
        id: events.id,
        organizationId: events.organizationId,
        name: events.name,
        description: events.description,
        participantCount: events.participantCount,
        availableFunds: events.availableFunds,
        isActive: events.isActive,
        createdBy: events.createdBy,
        createdAt: events.createdAt,
        updatedAt: events.updatedAt,
      });

    if (!updated) {
      return null;
    }

    const record: ActiveEventRecord = {
      ...updated,
      participantCount: updated.participantCount ?? 0,
    };

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: record.organizationId,
        action: params.input.isActive === false ? "event.deleted" : "event.updated",
        objectType: "event",
        objectId: record.id,
        requestId: params.requestId,
        beforeState: {
          name: params.event.name,
          description: params.event.description,
          participantCount: params.event.participantCount,
          availableFunds: params.event.availableFunds,
          isActive: params.event.isActive,
        },
        afterState: {
          name: record.name,
          description: record.description,
          participantCount: record.participantCount,
          availableFunds: record.availableFunds,
          isActive: record.isActive,
        },
      },
      tx
    );

    return serializeEvent(record);
  });
}
