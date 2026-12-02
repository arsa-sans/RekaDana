import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireMembership, requireRole } from "@/server/authorization";
import { handleMemberError } from "@/server/http/member-error";
import { parseJsonBody, validateUuidParam } from "@/server/http/request";
import { apiError, apiSuccess, formatZodErrors } from "@/server/http/response";
import { updateOrganizationMember } from "@/server/modules/members.service";
import { updateOrganizationMemberSchema } from "@/server/validation/organizations";

type RouteContextParams = {
  params: Promise<{ orgId: string; memberId: string }>;
};

export async function PATCH(req: NextRequest, context: RouteContextParams) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const { orgId, memberId } = await context.params;
  const orgValidation = validateUuidParam(orgId, "organisasi", requestId);
  if (!orgValidation.ok) return orgValidation.response;

  const memberValidation = validateUuidParam(memberId, "anggota", requestId);
  if (!memberValidation.ok) return memberValidation.response;

  const membershipResult = await requireMembership(
    auth.user.id,
    orgValidation.value,
    requestId
  );
  if (!membershipResult.ok) return membershipResult.response;

  const roleResult = requireRole(
    membershipResult.membership,
    ["ketua_kegiatan"],
    requestId
  );
  if (!roleResult.ok) return roleResult.response;

  const bodyResult = await parseJsonBody(req, requestId);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = updateOrganizationMemberSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Data pembaruan anggota tidak valid.",
      422,
      formatZodErrors(parsed.error),
      requestId
    );
  }

  try {
    const updated = await updateOrganizationMember({
      organizationId: orgValidation.value,
      memberId: memberValidation.value,
      actorId: auth.user.id,
      role: parsed.data.role,
      isActive: parsed.data.isActive,
      requestId,
    });
    return apiSuccess(updated, 200, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}

export async function DELETE(req: NextRequest, context: RouteContextParams) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const { orgId, memberId } = await context.params;
  const orgValidation = validateUuidParam(orgId, "organisasi", requestId);
  if (!orgValidation.ok) return orgValidation.response;

  const memberValidation = validateUuidParam(memberId, "anggota", requestId);
  if (!memberValidation.ok) return memberValidation.response;

  const membershipResult = await requireMembership(
    auth.user.id,
    orgValidation.value,
    requestId
  );
  if (!membershipResult.ok) return membershipResult.response;

  const roleResult = requireRole(
    membershipResult.membership,
    ["ketua_kegiatan"],
    requestId
  );
  if (!roleResult.ok) return roleResult.response;

  try {
    const removed = await updateOrganizationMember({
      organizationId: orgValidation.value,
      memberId: memberValidation.value,
      actorId: auth.user.id,
      isActive: false,
      requestId,
    });
    return apiSuccess(removed, 200, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}
