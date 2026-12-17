import { apiRoute, readJson } from "@/compliance/lib/api";
import { authorizeDesktop, disconnectDesktop } from "@/compliance/lib/desktop-auth";
import { desktopAction, desktopProject } from "@/compliance/lib/desktop-project";
import { authorizeToken } from "@/compliance/lib/tokens";
import { enforceRateLimit } from "@/compliance/lib/rate-limit";

const desktop = apiRoute(
  async (request) => {
    const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
    if (request.method === "DELETE") {
      await disconnectDesktop(token);
      return Response.json({ revoked: true });
    }
    const legacy = token?.startsWith("mc_") ?? false;
    const access = legacy ? await authorizeToken(token) : await authorizeDesktop(token);
    await enforceRateLimit(["desktop:" + access.userId]);
    if (request.method === "POST") return desktopAction(access, await readJson(request), legacy);
    return Response.json(await desktopProject(access, legacy));
  },
  { mutating: true }
);

export { desktop as GET, desktop as POST, desktop as DELETE };
