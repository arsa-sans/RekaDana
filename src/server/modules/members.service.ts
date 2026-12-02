import { randomInt } from "node:crypto";
import { and, asc, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type { MembershipRole } from "@/server/authorization";
import { db } from "@/server/db";
import {
  memberships,
  organizationInvites,
  organizations,
  users,
} from "@/server/db/schema";
import { getPgErrorCode } from "@/server/http/request";
import type { OrganizationItem } from "./organizations.service";

// Alphabet excludes ambiguous characters (0/O, 1/I/L) for verbal/chat sharing.
const INVITE_CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export type OrganizationMemberItem = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  isActive: boolean;
  joinedAt: Date;
};

export type OrganizationInviteItem = {
  id: string;
  organizationId: string;
  code: string;
  role: MembershipRole;
  createdBy: string;
  createdByName: string | null;
  expiresAt: Date | null;
  createdAt: Date;
};

export type JoinOrganizationResult = {
  organization: OrganizationItem;
  alreadyMember: boolean;
};

export class UserNotFoundByEmailError extends Error {
  constructor() {
    super(
      "Akun dengan email tersebut belum terdaftar. Minta rekan Anda mendaftar terlebih dahulu atau bagikan kode undangan."
    );
    this.name = "UserNotFoundByEmailError";
  }
}

export class MemberAlreadyActiveError extends Error {
  constructor() {
    super("Pengguna tersebut sudah terdaftar sebagai anggota aktif organisasi.");
    this.name = "MemberAlreadyActiveError";
  }
}

export class MemberNotFoundError extends Error {
  constructor() {
    super("Anggota organisasi tidak ditemukan.");
    this.name = "MemberNotFoundError";
  }
}

export class LastKetuaForbiddenError extends Error {
  constructor() {
    super("Organisasi harus memiliki minimal satu Ketua Kegiatan aktif.");
    this.name = "LastKetuaForbiddenError";
  }
}

export class InviteNotFoundOrExpiredError extends Error {
  constructor() {
    super("Kode undangan tidak ditemukan atau sudah tidak berlaku.");
    this.name = "InviteNotFoundOrExpiredError";
  }
}

function generateReadableInviteCode(): string {
  let suffix = "";
  for (let i = 0; i < 6; i += 1) {
    suffix += INVITE_CODE_CHARS[randomInt(0, INVITE_CODE_CHARS.length)];
  }
  return `RD-${suffix}`;
}

export async function listOrganizationMembers(
  organizationId: string
): Promise<OrganizationMemberItem[]> {
  const rows = await db
    .select({
      membershipId: memberships.id,
      userId: users.id,
      name: users.name,
      email: users.email,
      role: memberships.role,
      isActive: memberships.isActive,
      joinedAt: memberships.joinedAt,
    })
    .from(memberships)
    .innerJoin(users, eq(memberships.userId, users.id))
    .where(
      and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.isActive, true),
        eq(users.isActive, true)
      )
    )
    .orderBy(asc(memberships.joinedAt));

  const roleOrder: Record<MembershipRole, number> = {
    ketua_kegiatan: 0,
    bendahara: 1,
    panitia_anggota: 2,
  };

  return rows.sort((a, b) => roleOrder[a.role] - roleOrder[b.role]);
}

export async function addOrganizationMember(params: {
  organizationId: string;
  actorId: string;
  email: string;
  role: MembershipRole;
  requestId: string;
}): Promise<OrganizationMemberItem> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const [targetUser] = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (!targetUser || !targetUser.isActive) {
    throw new UserNotFoundByEmailError();
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: memberships.id,
        role: memberships.role,
        isActive: memberships.isActive,
        joinedAt: memberships.joinedAt,
      })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, targetUser.id),
          eq(memberships.organizationId, params.organizationId)
        )
      )
      .limit(1);

    if (existing && existing.isActive) {
      throw new MemberAlreadyActiveError();
    }

    if (existing && !existing.isActive) {
      const now = new Date();
      const [updated] = await tx
        .update(memberships)
        .set({
          role: params.role,
          isActive: true,
          joinedAt: now,
        })
        .where(eq(memberships.id, existing.id))
        .returning({
          id: memberships.id,
          role: memberships.role,
          isActive: memberships.isActive,
          joinedAt: memberships.joinedAt,
        });

      if (!updated) {
        throw new Error("Gagal mengaktifkan kembali anggota.");
      }

      await recordAuditLog(
        {
          actorId: params.actorId,
          organizationId: params.organizationId,
          action: "membership.added",
          objectType: "membership",
          objectId: updated.id,
          requestId: params.requestId,
          beforeState: { isActive: false, role: existing.role },
          afterState: {
            userId: targetUser.id,
            email: targetUser.email,
            role: updated.role,
            isActive: true,
          },
        },
        tx
      );

      return {
        membershipId: updated.id,
        userId: targetUser.id,
        name: targetUser.name,
        email: targetUser.email,
        role: updated.role,
        isActive: updated.isActive,
        joinedAt: updated.joinedAt,
      };
    }

    const [created] = await tx
      .insert(memberships)
      .values({
        userId: targetUser.id,
        organizationId: params.organizationId,
        role: params.role,
        isActive: true,
      })
      .returning({
        id: memberships.id,
        role: memberships.role,
        isActive: memberships.isActive,
        joinedAt: memberships.joinedAt,
      });

    if (!created) {
      throw new Error("Gagal menambahkan anggota organisasi.");
    }

    await recordAuditLog(
      {
        actorId: params.actorId,
        organizationId: params.organizationId,
        action: "membership.added",
        objectType: "membership",
        objectId: created.id,
        requestId: params.requestId,
        afterState: {
          userId: targetUser.id,
          email: targetUser.email,
          role: created.role,
        },
      },
      tx
    );

    return {
      membershipId: created.id,
      userId: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
      role: created.role,
      isActive: created.isActive,
      joinedAt: created.joinedAt,
    };
  });
}

async function countActiveKetua(
  executor: Pick<typeof db, "select">,
  organizationId: string
): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(memberships)
    .where(
      and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.role, "ketua_kegiatan"),
        eq(memberships.isActive, true)
      )
    );
  return row?.count ?? 0;
}

export async function updateOrganizationMember(params: {
  organizationId: string;
  memberId: string;
  actorId: string;
  role?: MembershipRole;
  isActive?: boolean;
  requestId: string;
}): Promise<OrganizationMemberItem> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: memberships.id,
        userId: memberships.userId,
        role: memberships.role,
        isActive: memberships.isActive,
        joinedAt: memberships.joinedAt,
        name: users.name,
        email: users.email,
      })
      .from(memberships)
      .innerJoin(users, eq(memberships.userId, users.id))
      .where(
        and(
          eq(memberships.id, params.memberId),
          eq(memberships.organizationId, params.organizationId)
        )
      )
      .limit(1);

    if (!existing) {
      throw new MemberNotFoundError();
    }

    const nextRole = params.role ?? existing.role;
    const nextActive = params.isActive ?? existing.isActive;

    const losesKetuaSeat =
      existing.isActive &&
      existing.role === "ketua_kegiatan" &&
      (!nextActive || nextRole !== "ketua_kegiatan");

    if (losesKetuaSeat) {
      const ketuaCount = await countActiveKetua(tx, params.organizationId);
      if (ketuaCount <= 1) {
        throw new LastKetuaForbiddenError();
      }
    }

    const [updated] = await tx
      .update(memberships)
      .set({
        role: nextRole,
        isActive: nextActive,
      })
      .where(eq(memberships.id, existing.id))
      .returning({
        id: memberships.id,
        role: memberships.role,
        isActive: memberships.isActive,
        joinedAt: memberships.joinedAt,
      });

    if (!updated) {
      throw new MemberNotFoundError();
    }

    await recordAuditLog(
      {
        actorId: params.actorId,
        organizationId: params.organizationId,
        action: nextActive ? "membership.updated" : "membership.removed",
        objectType: "membership",
        objectId: updated.id,
        requestId: params.requestId,
        beforeState: {
          role: existing.role,
          isActive: existing.isActive,
        },
        afterState: {
          role: updated.role,
          isActive: updated.isActive,
        },
      },
      tx
    );

    return {
      membershipId: updated.id,
      userId: existing.userId,
      name: existing.name,
      email: existing.email,
      role: updated.role,
      isActive: updated.isActive,
      joinedAt: updated.joinedAt,
    };
  });
}

export async function listOrganizationInvites(
  organizationId: string
): Promise<OrganizationInviteItem[]> {
  const now = new Date();
  return db
    .select({
      id: organizationInvites.id,
      organizationId: organizationInvites.organizationId,
      code: organizationInvites.code,
      role: organizationInvites.role,
      createdBy: organizationInvites.createdBy,
      createdByName: users.name,
      expiresAt: organizationInvites.expiresAt,
      createdAt: organizationInvites.createdAt,
    })
    .from(organizationInvites)
    .leftJoin(users, eq(organizationInvites.createdBy, users.id))
    .where(
      and(
        eq(organizationInvites.organizationId, organizationId),
        eq(organizationInvites.isActive, true),
        or(
          isNull(organizationInvites.expiresAt),
          gt(organizationInvites.expiresAt, now)
        )
      )
    )
    .orderBy(desc(organizationInvites.createdAt));
}

export async function createOrganizationInvite(params: {
  organizationId: string;
  actorId: string;
  role: MembershipRole;
  expiresInDays?: number;
  requestId: string;
}): Promise<OrganizationInviteItem> {
  const expiresAt = params.expiresInDays
    ? new Date(Date.now() + params.expiresInDays * 24 * 60 * 60 * 1000)
    : null;

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = generateReadableInviteCode();
    try {
      return await db.transaction(async (tx) => {
        const [created] = await tx
          .insert(organizationInvites)
          .values({
            organizationId: params.organizationId,
            code,
            role: params.role,
            createdBy: params.actorId,
            isActive: true,
            expiresAt,
          })
          .returning();

        if (!created) {
          throw new Error("Gagal membuat kode undangan.");
        }

        const [creator] = await tx
          .select({ name: users.name })
          .from(users)
          .where(eq(users.id, params.actorId))
          .limit(1);

        await recordAuditLog(
          {
            actorId: params.actorId,
            organizationId: params.organizationId,
            action: "organization_invite.created",
            objectType: "organization_invite",
            objectId: created.id,
            requestId: params.requestId,
            afterState: {
              code: created.code,
              role: created.role,
              expiresAt: created.expiresAt,
            },
          },
          tx
        );

        return {
          id: created.id,
          organizationId: created.organizationId,
          code: created.code,
          role: created.role,
          createdBy: created.createdBy,
          createdByName: creator?.name ?? null,
          expiresAt: created.expiresAt,
          createdAt: created.createdAt,
        };
      });
    } catch (error: unknown) {
      if (getPgErrorCode(error) === "23505") {
        continue;
      }
      throw error;
    }
  }

  throw new Error("Gagal menghasilkan kode undangan unik.");
}

export async function revokeOrganizationInvite(params: {
  organizationId: string;
  inviteId: string;
  actorId: string;
  requestId: string;
}): Promise<void> {
  const [updated] = await db
    .update(organizationInvites)
    .set({ isActive: false })
    .where(
      and(
        eq(organizationInvites.id, params.inviteId),
        eq(organizationInvites.organizationId, params.organizationId),
        eq(organizationInvites.isActive, true)
      )
    )
    .returning({ id: organizationInvites.id, code: organizationInvites.code });

  if (!updated) {
    throw new InviteNotFoundOrExpiredError();
  }

  await recordAuditLog({
    actorId: params.actorId,
    organizationId: params.organizationId,
    action: "organization_invite.revoked",
    objectType: "organization_invite",
    objectId: updated.id,
    requestId: params.requestId,
    beforeState: { code: updated.code, isActive: true },
    afterState: { code: updated.code, isActive: false },
  });
}

export async function joinOrganizationByInviteCode(params: {
  userId: string;
  code: string;
  requestId: string;
}): Promise<JoinOrganizationResult> {
  const normalizedCode = params.code.trim().toUpperCase();
  const now = new Date();

  const [inviteRow] = await db
    .select({
      inviteId: organizationInvites.id,
      role: organizationInvites.role,
      expiresAt: organizationInvites.expiresAt,
      orgId: organizations.id,
      orgName: organizations.name,
      orgSlug: organizations.slug,
      orgCreatedAt: organizations.createdAt,
      orgUpdatedAt: organizations.updatedAt,
    })
    .from(organizationInvites)
    .innerJoin(organizations, eq(organizationInvites.organizationId, organizations.id))
    .where(
      and(
        eq(organizationInvites.code, normalizedCode),
        eq(organizationInvites.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .limit(1);

  if (!inviteRow) {
    throw new InviteNotFoundOrExpiredError();
  }

  if (inviteRow.expiresAt && inviteRow.expiresAt <= now) {
    throw new InviteNotFoundOrExpiredError();
  }

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: memberships.id,
        role: memberships.role,
        isActive: memberships.isActive,
        joinedAt: memberships.joinedAt,
      })
      .from(memberships)
      .where(
        and(
          eq(memberships.userId, params.userId),
          eq(memberships.organizationId, inviteRow.orgId)
        )
      )
      .limit(1);

    if (existing && existing.isActive) {
      return {
        alreadyMember: true,
        organization: {
          id: inviteRow.orgId,
          name: inviteRow.orgName,
          slug: inviteRow.orgSlug,
          role: existing.role,
          joinedAt: existing.joinedAt,
          createdAt: inviteRow.orgCreatedAt,
          updatedAt: inviteRow.orgUpdatedAt,
        },
      };
    }

    if (existing && !existing.isActive) {
      const [reactivated] = await tx
        .update(memberships)
        .set({
          role: inviteRow.role,
          isActive: true,
          joinedAt: now,
        })
        .where(eq(memberships.id, existing.id))
        .returning({
          id: memberships.id,
          role: memberships.role,
          joinedAt: memberships.joinedAt,
        });

      if (!reactivated) {
        throw new Error("Gagal bergabung kembali ke organisasi.");
      }

      await recordAuditLog(
        {
          actorId: params.userId,
          organizationId: inviteRow.orgId,
          action: "organization_invite.joined",
          objectType: "membership",
          objectId: reactivated.id,
          requestId: params.requestId,
          afterState: {
            inviteId: inviteRow.inviteId,
            code: normalizedCode,
            role: reactivated.role,
          },
        },
        tx
      );

      return {
        alreadyMember: false,
        organization: {
          id: inviteRow.orgId,
          name: inviteRow.orgName,
          slug: inviteRow.orgSlug,
          role: reactivated.role,
          joinedAt: reactivated.joinedAt,
          createdAt: inviteRow.orgCreatedAt,
          updatedAt: inviteRow.orgUpdatedAt,
        },
      };
    }

    const [created] = await tx
      .insert(memberships)
      .values({
        userId: params.userId,
        organizationId: inviteRow.orgId,
        role: inviteRow.role,
        isActive: true,
      })
      .returning({
        id: memberships.id,
        role: memberships.role,
        joinedAt: memberships.joinedAt,
      });

    if (!created) {
      throw new Error("Gagal mendaftarkan keanggotaan organisasi.");
    }

    await recordAuditLog(
      {
        actorId: params.userId,
        organizationId: inviteRow.orgId,
        action: "organization_invite.joined",
        objectType: "membership",
        objectId: created.id,
        requestId: params.requestId,
        afterState: {
          inviteId: inviteRow.inviteId,
          code: normalizedCode,
          role: created.role,
        },
      },
      tx
    );

    return {
      alreadyMember: false,
      organization: {
        id: inviteRow.orgId,
        name: inviteRow.orgName,
        slug: inviteRow.orgSlug,
        role: created.role,
        joinedAt: created.joinedAt,
        createdAt: inviteRow.orgCreatedAt,
        updatedAt: inviteRow.orgUpdatedAt,
      },
    };
  });
}
