import {
  StargateOriginError,
  StargateSessionRequiredError,
} from "@36node/next-stargate";
import { StargateApiError } from "@36node/stargate-sdk";
import { NextResponse } from "next/server";

export function errorResponse(error: unknown) {
  if (error instanceof StargateOriginError) {
    return NextResponse.json({ error: "ORIGIN_INVALID" }, { status: 403 });
  }
  if (error instanceof StargateSessionRequiredError) {
    return NextResponse.json({ error: "SESSION_REQUIRED" }, { status: 401 });
  }
  if (
    error instanceof StargateApiError &&
    error.status < 500 &&
    error.code !== "API_KEY_INVALID"
  ) {
    return NextResponse.json({ error: error.code }, { status: error.status });
  }
  return NextResponse.json({ error: "SERVICE_UNAVAILABLE" }, { status: 503 });
}

export async function input(
  request: Request
): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.includes("application/json")) {
    return await request.json();
  }
  return Object.fromEntries(await request.formData());
}
