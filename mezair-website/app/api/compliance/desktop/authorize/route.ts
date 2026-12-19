import { apiRoute } from "@/compliance/lib/api";
import { approveDesktop } from "@/compliance/lib/desktop-auth";

export const POST = apiRoute(
  async (request) => {
    if (!request.headers.get("origin")) throw new Error("INVALID_ORIGIN");
    const url = await approveDesktop(await request.formData());
    return new Response(null, {
      status: 303,
      headers: { location: url.href, "referrer-policy": "no-referrer" },
    });
  },
  { mutating: true }
);
