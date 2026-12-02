import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireMembership, requireRole } from "@/server/authorization";
import { handleMemberError } from "@/server/http/member-error";
import { validateUuidParam } from "@/server/http/request";
import { apiSuccess } from "@/server/http/response";
import { revokeOrganizationInvite } from "@/server/modules/members.service";

type RouteContextParams = {
  params: Promise<{ orgId: string; inviteId: string }>;
};

export async function DELETE(req: NextRequest, context: RouteContextParams) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const { orgId, inviteId } = await context.params;
  const orgValidation = validateUuidParam(orgId, "organisasi", requestId);
  if (!orgValidation.ok) return orgValidation.response;

  const inviteValidation = validateUuidParam(inviteId, "undangan", requestId);
  if (!inviteValidation.ok) return inviteValidation.response;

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
    await revokeOrganizationInvite({
      organizationId: orgValidation.value,
      inviteId: inviteValidation.value,
      actorId: auth.user.id,
      requestId,
    });
    return apiSuccess({ id: inviteValidation.value, revoked: true }, 200, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}
