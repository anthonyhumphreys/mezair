"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { workspaceCookie } from "@/compliance/lib/organisation";

export async function selectComplianceWorkspace(form: FormData) {
  const key = form.get("workspace");
  const jar = await cookies();
  // Selection is a preference. Every request separately checks the paid seat.
  if (typeof key === "string" && /^team:[a-zA-Z0-9_-]{1,255}$/.test(key)) {
    jar.set(workspaceCookie, key, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
    });
  } else jar.delete(workspaceCookie);
  redirect("/compliance");
}
