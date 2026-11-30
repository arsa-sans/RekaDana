import { NextResponse } from "next/server";
import { internalServerError } from "@/server/http/request";
import { apiError } from "@/server/http/response";
import {
  MaxActiveScenariosError,
  ScenarioArchivedError,
  ScenarioDeficitError,
  ScenarioImmutableError,
  ScenarioItemNotFoundError,
  ScenarioNotFoundError,
} from "@/server/modules/scenarios.service";

export function handleScenarioError(error: unknown, requestId: string): NextResponse {
  if (error instanceof ScenarioNotFoundError) {
    return apiError("SCENARIO_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof ScenarioItemNotFoundError) {
    return apiError("SCENARIO_ITEM_NOT_FOUND", error.message, 404, {}, requestId);
  }
  if (error instanceof ScenarioImmutableError) {
    return apiError("SCENARIO_IMMUTABLE", error.message, 409, {}, requestId);
  }
  if (error instanceof ScenarioArchivedError) {
    return apiError("SCENARIO_ARCHIVED", error.message, 409, {}, requestId);
  }
  if (error instanceof ScenarioDeficitError) {
    return apiError("SCENARIO_DEFICIT", error.message, 422, {}, requestId);
  }
  if (error instanceof MaxActiveScenariosError) {
    return apiError("MAX_ACTIVE_SCENARIOS_REACHED", error.message, 422, {}, requestId);
  }

  return internalServerError(requestId);
}
