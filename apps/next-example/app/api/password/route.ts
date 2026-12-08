import { NextResponse } from "next/server";

import { errorResponse, input } from "../../../lib/responses";
import { stargate } from "../../../lib/stargate";

export async function POST(request: Request) {
  try {
    const body = await input(request);
    if (
      typeof body?.currentPassword !== "string" ||
      typeof body?.newPassword !== "string"
    ) {
      return NextResponse.json({ error: "INPUT_INVALID" }, { status: 400 });
    }
    await stargate().changePassword({
      currentPassword: body.currentPassword,
      newPassword: body.newPassword,
    });
    return request.headers.get("content-type")?.includes("application/json")
      ? new NextResponse(null, { status: 204 })
      : NextResponse.redirect(
          new URL("/dashboard?updated=1", request.url),
          303
        );
  } catch (error) {
    return errorResponse(error);
  }
}
