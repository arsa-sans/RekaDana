import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireMembership, requireRole } from "@/server/authorization";
import { handleMemberError } from "@/server/http/member-error";
import { parseOptionalJsonBody, validateUuidParam } from "@/server/http/request";
import { apiError, apiSuccess, formatZodErrors } from "@/server/http/response";
import {
  createOrganizationInvite,
  listOrganizationInvites,
} from "@/server/modules/members.service";
import { createOrganizationInviteSchema } from "@/server/validation/organizations";

type RouteContextParams = {
  params: Promise<{ orgId: string }>;
};

export async function GET(req: NextRequest, context: RouteContextParams) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const { orgId } = await context.params;
  const orgValidation = validateUuidParam(orgId, "organisasi", requestId);
  if (!orgValidation.ok) return orgValidation.response;

  const membershipResult = await requireMembership(
    auth.user.id,
    orgValidation.value,
    requestId
  );
  if (!membershipResult.ok) return membershipResult.response;

  const roleResult = requireRole(
    membershipResult.membership,
    ["ketua_kegiatan", "bendahara"],
    requestId
  );
  if (!roleResult.ok) return roleResult.response;

  try {
    const invites = await listOrganizationInvites(orgValidation.value);
    return apiSuccess(invites, 200, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}

export async function POST(req: NextRequest, context: RouteContextParams) {
  const requestId = randomUUID();

  const auth = await requireAuth(req, requestId);
  if (!auth.ok) return auth.response;

  const { orgId } = await context.params;
  const orgValidation = validateUuidParam(orgId, "organisasi", requestId);
  if (!orgValidation.ok) return orgValidation.response;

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

  const bodyResult = await parseOptionalJsonBody(req, requestId);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = createOrganizationInviteSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Data kode undangan tidak valid.",
      422,
      formatZodErrors(parsed.error),
      requestId
    );
  }

  try {
    const invite = await createOrganizationInvite({
      organizationId: orgValidation.value,
      actorId: auth.user.id,
      role: parsed.data.role,
      expiresInDays: parsed.data.expiresInDays,
      requestId,
    });
    return apiSuccess(invite, 201, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}
