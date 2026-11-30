import { randomBytes } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { recordAuditLog } from "@/server/audit";
import type { MembershipRole } from "@/server/authorization";
import { db } from "@/server/db";
import { memberships, organizations } from "@/server/db/schema";
import { getPgErrorCode } from "@/server/http/request";

export type OrganizationItem = {
  id: string;
  name: string;
  slug: string;
  role: MembershipRole;
  joinedAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

export class OrganizationSlugConflictError extends Error {
  constructor() {
    super("Slug organisasi sudah digunakan.");
    this.name = "OrganizationSlugConflictError";
  }
}

function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);

  return base || "organisasi";
}

export async function listUserOrganizations(
  userId: string
): Promise<OrganizationItem[]> {
  return db
    .select({
      id: organizations.id,
      name: organizations.name,
      slug: organizations.slug,
      role: memberships.role,
      joinedAt: memberships.joinedAt,
      createdAt: organizations.createdAt,
      updatedAt: organizations.updatedAt,
    })
    .from(memberships)
    .innerJoin(organizations, eq(memberships.organizationId, organizations.id))
    .where(
      and(
        eq(memberships.userId, userId),
        eq(memberships.isActive, true),
        eq(organizations.isActive, true)
      )
    )
    .orderBy(asc(organizations.createdAt));
}

export async function createOrganization(params: {
  userId: string;
  name: string;
  slug?: string;
  requestId: string;
}): Promise<OrganizationItem> {
  const hasExplicitSlug = params.slug !== undefined;
  const baseSlug = params.slug ?? slugifyName(params.name);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidateSlug =
      attempt === 0 || hasExplicitSlug
        ? baseSlug
        : `${baseSlug}-${randomBytes(2).toString("hex")}`;

    try {
      return await db.transaction(async (tx) => {
        const [org] = await tx
          .insert(organizations)
          .values({
            name: params.name,
            slug: candidateSlug,
          })
          .returning({
            id: organizations.id,
            name: organizations.name,
            slug: organizations.slug,
            createdAt: organizations.createdAt,
            updatedAt: organizations.updatedAt,
          });

        if (!org) {
          throw new Error("Gagal menyimpan organisasi baru.");
        }

        const [membership] = await tx
          .insert(memberships)
          .values({
            userId: params.userId,
            organizationId: org.id,
            role: "ketua_kegiatan",
            isActive: true,
          })
          .returning({
            role: memberships.role,
            joinedAt: memberships.joinedAt,
          });

        if (!membership) {
          throw new Error("Gagal menetapkan keanggotaan pembuat organisasi.");
        }

        await recordAuditLog(
          {
            actorId: params.userId,
            organizationId: org.id,
            action: "organization.created",
            objectType: "organization",
            objectId: org.id,
            requestId: params.requestId,
            afterState: {
              name: org.name,
              slug: org.slug,
              creatorRole: membership.role,
            },
          },
          tx
        );

        return {
          id: org.id,
          name: org.name,
          slug: org.slug,
          role: membership.role,
          joinedAt: membership.joinedAt,
          createdAt: org.createdAt,
          updatedAt: org.updatedAt,
        };
      });
    } catch (error: unknown) {
      const pgCode = getPgErrorCode(error);
      if (pgCode === "23505") {
        if (hasExplicitSlug) {
          throw new OrganizationSlugConflictError();
        }
        // Retry with a random suffix when an auto-derived slug collides.
        continue;
      }
      throw error;
    }
  }

  throw new OrganizationSlugConflictError();
}
