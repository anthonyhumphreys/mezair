import { eq } from "drizzle-orm";
import { getDb } from "./db";
import { frameworkTemplates, frameworkVersions } from "./db/schema";
import { dpiaFramework, securityFramework } from "./frameworks";

async function main() {
  for (const definition of [dpiaFramework, securityFramework]) {
    const existing = await getDb()
      .select()
      .from(frameworkTemplates)
      .where(eq(frameworkTemplates.key, definition.key));
    if (existing.some((template) => template.organisationId === null)) continue;
    const [template] = await getDb()
      .insert(frameworkTemplates)
      .values({ key: definition.key, name: definition.name, description: definition.description })
      .returning();
    await getDb()
      .insert(frameworkVersions)
      .values({
        templateId: template.id,
        version: 1,
        state: "published",
        definition,
        publishedAt: new Date()
      });
  }
  process.stdout.write("Seeded first-party framework catalogue.\n");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
