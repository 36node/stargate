import { StargateOAuthError } from "@36node/next-stargate";
import { StargateApiError } from "@36node/stargate-sdk";

import { stargate } from "../../../../../lib/stargate";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: {
    params: Promise<{ provider: string }>;
  }
) {
  const { provider } = await context.params;
  if (provider !== "github" && provider !== "google" && provider !== "wechat") {
    return new Response("Not found", { status: 404 });
  }
  let location = "/dashboard";
  try {
    await stargate().handleOAuthCallback(provider, request);
  } catch (error) {
    if (
      error instanceof StargateOAuthError ||
      (error instanceof StargateApiError && [401, 404].includes(error.status))
    ) {
      location = "/login?error=oauth";
    } else {
      throw error;
    }
  }
  return new Response(null, {
    status: 303,
    headers: {
      location,
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
