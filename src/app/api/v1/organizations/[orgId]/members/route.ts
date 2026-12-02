import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { requireAuth } from "@/server/auth/session";
import { requireMembership, requireRole } from "@/server/authorization";
import { handleMemberError } from "@/server/http/member-error";
import { parseJsonBody, validateUuidParam } from "@/server/http/request";
import { apiError, apiSuccess, formatZodErrors } from "@/server/http/response";
import {
  addOrganizationMember,
  listOrganizationMembers,
} from "@/server/modules/members.service";
import { addOrganizationMemberSchema } from "@/server/validation/organizations";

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

  try {
    const members = await listOrganizationMembers(orgValidation.value);
    return apiSuccess(members, 200, requestId);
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

  const bodyResult = await parseJsonBody(req, requestId);
  if (!bodyResult.ok) return bodyResult.response;

  const parsed = addOrganizationMemberSchema.safeParse(bodyResult.data);
  if (!parsed.success) {
    return apiError(
      "VALIDATION_ERROR",
      "Data anggota tidak valid.",
      422,
      formatZodErrors(parsed.error),
      requestId
    );
  }

  try {
    const member = await addOrganizationMember({
      organizationId: orgValidation.value,
      actorId: auth.user.id,
      email: parsed.data.email,
      role: parsed.data.role,
      requestId,
    });
    return apiSuccess(member, 201, requestId);
  } catch (error: unknown) {
    return handleMemberError(error, requestId);
  }
}
