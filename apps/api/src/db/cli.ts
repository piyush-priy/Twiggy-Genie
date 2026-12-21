import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { checkCatalogue } from "./seed.js";

config({ path: fileURLToPath(new URL("../../../../.env", import.meta.url)), quiet: true });

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL in the root .env file");
  const client = postgres(url, { max: 1, connect_timeout: 5, onnotice: () => {} });
  const db = drizzle(client);
  try {
    const command = process.argv[2];
    if (command === "migrate") {
      await migrate(db, { migrationsFolder: fileURLToPath(new URL("./migrations", import.meta.url)) });
      console.log("Database migrations applied.");
    } else if (command === "seed" || command === "check") {
      console.log(await checkCatalogue(db, command === "seed"));
    } else {
      throw new Error("Expected migrate, seed or check");
    }
  } finally {
    await client.end();
  }
}

main().catch(error => {
  const cause = error.cause ?? error;
  console.error("Database command failed", cause.code ?? cause.name, cause.message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]"));
  process.exitCode = 1;
});
