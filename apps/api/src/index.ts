import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { createApp } from "./app.js";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL in the root .env file");
const client = postgres(process.env.DATABASE_URL, { connect_timeout: 5 });
const app = createApp(drizzle(client), process.env.TWIGGY_ENABLE_EVAL === "true");
const port = Number(process.env.PORT ?? 4000);

app.listen(port, () => {
  console.log(`Twiggy API listening on port ${port}`);
});
