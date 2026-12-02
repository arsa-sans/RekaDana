import { NextResponse } from "next/server";
import { internalServerError } from "@/server/http/request";
import { apiError } from "@/server/http/response";
import {
  InviteNotFoundOrExpiredError,
  LastKetuaForbiddenError,
  MemberAlreadyActiveError,
  MemberNotFoundError,
  UserNotFoundByEmailError,
} from "@/server/modules/members.service";

export function handleMemberError(error: unknown, requestId: string): NextResponse {
  if (error instanceof UserNotFoundByEmailError) {
    return apiError("USER_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof MemberAlreadyActiveError) {
    return apiError("MEMBER_ALREADY_EXISTS", error.message, 409, {}, requestId);
  }
  if (error instanceof MemberNotFoundError) {
    return apiError("MEMBER_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof LastKetuaForbiddenError) {
    return apiError("LAST_KETUA_FORBIDDEN", error.message, 409, {}, requestId);
  }
  if (error instanceof InviteNotFoundOrExpiredError) {
    return apiError("INVITE_INVALID", error.message, 404, {}, requestId);
  }

  return internalServerError(requestId);
}
