import type { NextRequest } from "next/server";

import { stargate } from "./lib/stargate";

// Refreshes an expired access cookie and extends the session before rendering,
// so pages verify the session locally instead of contacting Stargate.
export function proxy(request: NextRequest) {
  return stargate().proxy(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
