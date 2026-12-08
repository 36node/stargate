import { NextResponse } from "next/server";

import { errorResponse } from "../../../lib/responses";
import { stargate } from "../../../lib/stargate";

export async function POST(request: Request) {
  try {
    await stargate().signOut();
    return NextResponse.redirect(new URL("/login", request.url), 303);
  } catch (error) {
    return errorResponse(error);
  }
}
