import { apiRoute, readJson } from "@/compliance/lib/api";
import { exchangeDesktop } from "@/compliance/lib/desktop-auth";
import { enforceRateLimit } from "@/compliance/lib/rate-limit";

export const POST = apiRoute(
  async (request) => {
    // This exchange is for the native client. Browser sessions cannot redeem codes.
    if (request.headers.has("origin")) throw new Error("INVALID_ORIGIN");
    await enforceRateLimit(["exchange:" + (request.headers.get("x-vercel-forwarded-for") ?? "local")], 60);
    return Response.json(await exchangeDesktop(await readJson(request)));
  },
  { mutating: true }
);
