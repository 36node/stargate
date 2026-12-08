import { NextResponse } from "next/server";

import { errorResponse, input } from "../../../lib/responses";
import { stargate } from "../../../lib/stargate";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    const session = await stargate().getSession();
    return NextResponse.json(
      { session },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = await input(request);
    if (typeof body?.login !== "string" || typeof body?.password !== "string") {
      return NextResponse.json({ error: "INPUT_INVALID" }, { status: 400 });
    }
    const session = await stargate().signIn({
      login: body.login,
      password: body.password,
    });
    return request.headers.get("content-type")?.includes("application/json")
      ? NextResponse.json({ session })
      : NextResponse.redirect(new URL("/dashboard", request.url), 303);
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE() {
  try {
    await stargate().signOut();
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return errorResponse(error);
  }
}
