import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/server/db";
import {
  budgetScenarios,
  budgetVersions,
  events,
  expenseRequests,
  memberships,
  organizations,
  payments,
} from "@/server/db/schema";
import { apiError } from "@/server/http/response";

export type MembershipRole = "ketua_kegiatan" | "bendahara" | "panitia_anggota";

export type ActiveMembership = {
  membershipId: string;
  userId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: MembershipRole;
};

export type ActiveEventRecord = {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  participantCount: number;
  availableFunds: string;
  isActive: boolean;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

export type RequireMembershipResult =
  | { ok: true; membership: ActiveMembership }
  | { ok: false; response: NextResponse };

export type RequireRoleResult =
  | { ok: true }
  | { ok: false; response: NextResponse };

export type RequireEventAccessResult =
  | { ok: true; event: ActiveEventRecord; membership: ActiveMembership }
  | { ok: false; response: NextResponse };

export type ActiveScenarioRecord = {
  id: string;
  eventId: string;
  name: string;
  description: string | null;
  isArchived: boolean;
  participantCount: number | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
};

export type RequireScenarioAccessResult =
  | {
      ok: true;
      scenario: ActiveScenarioRecord;
      event: ActiveEventRecord;
      membership: ActiveMembership;
    }
  | { ok: false; response: NextResponse };

export async function requireMembership(
  userId: string,
  organizationId: string,
  requestId: string
): Promise<RequireMembershipResult> {
  const [record] = await db
    .select({
      membershipId: memberships.id,
      userId: memberships.userId,
      organizationId: organizations.id,
      organizationName: organizations.name,
      organizationSlug: organizations.slug,
      role: memberships.role,
    })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.organizationId, organizations.id))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.organizationId, organizationId),
        eq(memberships.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!record) {
    return {
      ok: false,
      response: apiError(
        "ORGANIZATION_ACCESS_DENIED",
        "Anda bukan anggota aktif dari organisasi ini.",
        403,
        {},
        requestId
      ),
    };
  }

  return { ok: true, membership: record };
}

export function requireRole(
  membership: Pick<ActiveMembership, "role">,
  allowedRoles: readonly MembershipRole[],
  requestId: string
): RequireRoleResult {
  if (!allowedRoles.includes(membership.role)) {
    return {
      ok: false,
      response: apiError(
        "INSUFFICIENT_ROLE_PERMISSIONS",
        "Peran Anda tidak memiliki izin untuk melakukan tindakan ini.",
        403,
        {},
        requestId
      ),
    };
  }

  return { ok: true };
}

export async function requireEventAccess(
  userId: string,
  eventId: string,
  requestId: string
): Promise<RequireEventAccessResult> {
  const [event] = await db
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
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(events.id, eventId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!event) {
    return {
      ok: false,
      response: apiError(
        "EVENT_NOT_FOUND",
        "Kegiatan tidak ditemukan.",
        404,
        {},
        requestId
      ),
    };
  }

  // Enforce tenant isolation before returning event data from another organization.
  const membershipResult = await requireMembership(userId, event.organizationId, requestId);
  if (!membershipResult.ok) {
    return membershipResult;
  }

  return {
    ok: true,
    event: {
      ...event,
      participantCount: event.participantCount ?? 0,
    },
    membership: membershipResult.membership,
  };
}

export type ActiveBudgetVersionRecord = {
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
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RequireBudgetVersionAccessResult =
  | { ok: true; version: ActiveBudgetVersionRecord; event: ActiveEventRecord; membership: ActiveMembership }
  | { ok: false; response: NextResponse };

export async function requireBudgetVersionAccess(
  userId: string,
  versionId: string,
  requestId: string
): Promise<RequireBudgetVersionAccessResult> {
  const [row] = await db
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
      event: {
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
      },
    })
    .from(budgetVersions)
    .innerJoin(events, eq(budgetVersions.eventId, events.id))
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(budgetVersions.id, versionId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      response: apiError(
        "BUDGET_VERSION_NOT_FOUND",
        "Versi anggaran tidak ditemukan.",
        404,
        {},
        requestId
      ),
    };
  }

  const membershipResult = await requireMembership(userId, row.event.organizationId, requestId);
  if (!membershipResult.ok) {
    return membershipResult;
  }

  return {
    ok: true,
    version: {
      ...row.version,
      snapshotParticipantCount: row.version.snapshotParticipantCount ?? 0,
    },
    event: {
      ...row.event,
      participantCount: row.event.participantCount ?? 0,
    },
    membership: membershipResult.membership,
  };
}

export async function requireScenarioAccess(
  userId: string,
  scenarioId: string,
  requestId: string
): Promise<RequireScenarioAccessResult> {
  const [row] = await db
    .select({
      scenario: {
        id: budgetScenarios.id,
        eventId: budgetScenarios.eventId,
        name: budgetScenarios.name,
        description: budgetScenarios.description,
        isArchived: budgetScenarios.isArchived,
        participantCount: budgetScenarios.participantCount,
        createdBy: budgetScenarios.createdBy,
        createdAt: budgetScenarios.createdAt,
        updatedAt: budgetScenarios.updatedAt,
      },
      event: {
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
      },
    })
    .from(budgetScenarios)
    .innerJoin(events, eq(budgetScenarios.eventId, events.id))
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(budgetScenarios.id, scenarioId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      response: apiError(
        "SCENARIO_NOT_FOUND",
        "Skenario anggaran tidak ditemukan.",
        404,
        {},
        requestId
      ),
    };
  }

  const membershipResult = await requireMembership(
    userId,
    row.event.organizationId,
    requestId
  );
  if (!membershipResult.ok) {
    return membershipResult;
  }

  return {
    ok: true,
    scenario: row.scenario,
    event: {
      ...row.event,
      participantCount: row.event.participantCount ?? 0,
    },
    membership: membershipResult.membership,
  };
}

export type ExpenseRequestStatus =
  | "draft"
  | "submitted"
  | "approved"
  | "partially_paid"
  | "paid"
  | "rejected"
  | "cancelled";

export type ActiveExpenseRequestRecord = {
  id: string;
  eventId: string;
  budgetVersionId: string;
  budgetItemId: string | null;
  requestedBy: string;
  title: string;
  description: string | null;
  requestedAmount: string;
  approvedAmount: string | null;
  status: ExpenseRequestStatus;
  reviewedBy: string | null;
  reviewedAt: Date | null;
  rejectionReason: string | null;
  createdAt: Date;
  updatedAt: Date;
};

export type RequireExpenseRequestAccessResult =
  | {
      ok: true;
      expenseRequest: ActiveExpenseRequestRecord;
      event: ActiveEventRecord;
      membership: ActiveMembership;
    }
  | { ok: false; response: NextResponse };

export type ActivePaymentRecord = {
  id: string;
  expenseRequestId: string;
  idempotencyKey: string;
  amount: string;
  postedBy: string;
  postedAt: Date;
  notes: string | null;
  isReversed: boolean;
  createdAt: Date;
};

export type RequirePaymentAccessResult =
  | {
      ok: true;
      payment: ActivePaymentRecord;
      expenseRequest: ActiveExpenseRequestRecord;
      event: ActiveEventRecord;
      membership: ActiveMembership;
    }
  | { ok: false; response: NextResponse };

const expenseRequestSelectFields = {
  id: expenseRequests.id,
  eventId: expenseRequests.eventId,
  budgetVersionId: expenseRequests.budgetVersionId,
  budgetItemId: expenseRequests.budgetItemId,
  requestedBy: expenseRequests.requestedBy,
  title: expenseRequests.title,
  description: expenseRequests.description,
  requestedAmount: expenseRequests.requestedAmount,
  approvedAmount: expenseRequests.approvedAmount,
  status: expenseRequests.status,
  reviewedBy: expenseRequests.reviewedBy,
  reviewedAt: expenseRequests.reviewedAt,
  rejectionReason: expenseRequests.rejectionReason,
  createdAt: expenseRequests.createdAt,
  updatedAt: expenseRequests.updatedAt,
};

const eventSelectFields = {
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
};

export async function requireExpenseRequestAccess(
  userId: string,
  expenseRequestId: string,
  requestId: string
): Promise<RequireExpenseRequestAccessResult> {
  const [row] = await db
    .select({
      expenseRequest: expenseRequestSelectFields,
      event: eventSelectFields,
    })
    .from(expenseRequests)
    .innerJoin(events, eq(expenseRequests.eventId, events.id))
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(expenseRequests.id, expenseRequestId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      response: apiError(
        "EXPENSE_REQUEST_NOT_FOUND",
        "Permintaan pengeluaran tidak ditemukan.",
        404,
        {},
        requestId
      ),
    };
  }

  const membershipResult = await requireMembership(
    userId,
    row.event.organizationId,
    requestId
  );
  if (!membershipResult.ok) {
    return membershipResult;
  }

  return {
    ok: true,
    expenseRequest: row.expenseRequest,
    event: {
      ...row.event,
      participantCount: row.event.participantCount ?? 0,
    },
    membership: membershipResult.membership,
  };
}

export async function requirePaymentAccess(
  userId: string,
  paymentId: string,
  requestId: string
): Promise<RequirePaymentAccessResult> {
  const [row] = await db
    .select({
      payment: {
        id: payments.id,
        expenseRequestId: payments.expenseRequestId,
        idempotencyKey: payments.idempotencyKey,
        amount: payments.amount,
        postedBy: payments.postedBy,
        postedAt: payments.postedAt,
        notes: payments.notes,
        isReversed: payments.isReversed,
        createdAt: payments.createdAt,
      },
      expenseRequest: expenseRequestSelectFields,
      event: eventSelectFields,
    })
    .from(payments)
    .innerJoin(expenseRequests, eq(payments.expenseRequestId, expenseRequests.id))
    .innerJoin(events, eq(expenseRequests.eventId, events.id))
    .innerJoin(organizations, eq(events.organizationId, organizations.id))
    .where(
      and(
        eq(payments.id, paymentId),
        eq(events.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!row) {
    return {
      ok: false,
      response: apiError(
        "PAYMENT_NOT_FOUND",
        "Pembayaran tidak ditemukan.",
        404,
        {},
        requestId
      ),
    };
  }

  const membershipResult = await requireMembership(
    userId,
    row.event.organizationId,
    requestId
  );
  if (!membershipResult.ok) {
    return membershipResult;
  }

  return {
    ok: true,
    payment: row.payment,
    expenseRequest: row.expenseRequest,
    event: {
      ...row.event,
      participantCount: row.event.participantCount ?? 0,
    },
    membership: membershipResult.membership,
  };
}
