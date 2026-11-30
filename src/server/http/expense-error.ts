import { NextResponse } from "next/server";
import { internalServerError } from "@/server/http/request";
import { apiError } from "@/server/http/response";
import {
  BudgetItemNotFoundError,
  BudgetVersionMismatchError,
  ExceedsRemainingAmountError,
  ExceedsRequestedAmountError,
  ExceedsReversibleAmountError,
  ExpenseRequestNotFoundError,
  ExpenseRequestStatusError,
  ExpenseSelfApprovalForbiddenError,
  IdempotencyConflictError,
  InvalidAmountError,
  NoApprovedBudgetError,
  OverBudgetError,
  PaymentNotFoundError,
} from "@/server/modules/expenses.service";

export function handleExpenseError(error: unknown, requestId: string): NextResponse {
  if (error instanceof ExpenseRequestNotFoundError) {
    return apiError("EXPENSE_REQUEST_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof PaymentNotFoundError) {
    return apiError("PAYMENT_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof ExpenseSelfApprovalForbiddenError) {
    return apiError("SELF_APPROVAL_FORBIDDEN", error.message, 403, {}, requestId);
  }
  if (error instanceof BudgetVersionMismatchError) {
    return apiError("BUDGET_VERSION_MISMATCH", error.message, 409, {}, requestId);
  }
  if (error instanceof ExpenseRequestStatusError) {
    return apiError("EXPENSE_REQUEST_STATUS_ERROR", error.message, 409, {}, requestId);
  }
  if (error instanceof IdempotencyConflictError) {
    return apiError("IDEMPOTENCY_CONFLICT", error.message, 409, {}, requestId);
  }
  if (error instanceof InvalidAmountError) {
    return apiError("INVALID_AMOUNT", error.message, 422, {}, requestId);
  }
  if (error instanceof NoApprovedBudgetError) {
    return apiError("NO_APPROVED_BUDGET", error.message, 422, {}, requestId);
  }
  if (error instanceof BudgetItemNotFoundError) {
    return apiError("BUDGET_ITEM_NOT_FOUND", error.message, 422, {}, requestId);
  }
  if (error instanceof ExceedsRequestedAmountError) {
    return apiError("EXCEEDS_REQUESTED_AMOUNT", error.message, 422, {}, requestId);
  }
  if (error instanceof OverBudgetError) {
    return apiError("OVER_BUDGET", error.message, 422, {}, requestId);
  }
  if (error instanceof ExceedsRemainingAmountError) {
    return apiError("EXCEEDS_REMAINING_AMOUNT", error.message, 422, {}, requestId);
  }
  if (error instanceof ExceedsReversibleAmountError) {
    return apiError("EXCEEDS_REVERSIBLE_AMOUNT", error.message, 422, {}, requestId);
  }

  return internalServerError(requestId);
}
