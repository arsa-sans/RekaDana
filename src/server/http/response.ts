import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import type { ZodError } from "zod";

export type ApiSuccessResponse<T> = {
  data: T;
  request_id: string;
};

export type ApiErrorResponse = {
  error: {
    code: string;
    message: string;
    errors: Record<string, string[]>;
    request_id: string;
  };
};

export type PaginationMeta = {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
};

export type ApiPaginatedResponse<T> = {
  data: T[];
  pagination: PaginationMeta;
  request_id: string;
};

export function apiSuccess<T>(
  data: T,
  status: number = 200,
  requestId: string = randomUUID()
): NextResponse<ApiSuccessResponse<T>> {
  return NextResponse.json({ data, request_id: requestId }, { status });
}

export function apiPaginated<T>(
  data: T[],
  pagination: PaginationMeta,
  status: number = 200,
  requestId: string = randomUUID()
): NextResponse<ApiPaginatedResponse<T>> {
  return NextResponse.json({ data, pagination, request_id: requestId }, { status });
}

export function apiError(
  code: string,
  message: string,
  status: number,
  errors: Record<string, string[]> = {},
  requestId: string = randomUUID()
): NextResponse<ApiErrorResponse> {
  return NextResponse.json(
    { error: { code, message, errors, request_id: requestId } },
    { status }
  );
}

export function formatZodErrors(error: ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "general";
    (errors[key] ??= []).push(issue.message);
  }
  return errors;
}
