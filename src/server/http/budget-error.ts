import { NextResponse } from "next/server";
import { internalServerError } from "@/server/http/request";
import { apiError } from "@/server/http/response";
import {
  BudgetVersionNotFoundError,
  BudgetVersionStatusError,
  SelfApprovalForbiddenError,
  SelfRejectionForbiddenError,
} from "@/server/modules/budgets.service";

export function handleBudgetVersionError(error: unknown, requestId: string): NextResponse {
  if (error instanceof BudgetVersionNotFoundError) {
    return apiError("BUDGET_VERSION_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof BudgetVersionStatusError) {
    return apiError("BUDGET_VERSION_STATUS_ERROR", error.message, 409, {}, requestId);
  }
  if (error instanceof SelfApprovalForbiddenError) {
    return apiError("SELF_APPROVAL_FORBIDDEN", error.message, 403, {}, requestId);
  }
  if (error instanceof SelfRejectionForbiddenError) {
    return apiError("SELF_REJECTION_FORBIDDEN", error.message, 403, {}, requestId);
  }

  return internalServerError(requestId);
}
