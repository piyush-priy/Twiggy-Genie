import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { ZodError } from "zod";
import { sql } from "drizzle-orm";
import { dishes, restaurants } from "./db/schema.js";
import { authRoutes } from "./routes/auth.js";
import { trackingRoutes } from "./routes/tracking.js";
import { mcpRoutes } from "./mcp/server.js";

const handleError: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof ZodError) {
    res.status(400).json({
      error: "INVALID_INPUT",
      fields: error.issues.map(issue => issue.path.join(".") || "body"),
    });
    return;
  }
  if (error.type === "entity.parse.failed" || error.type === "entity.too.large") {
    res.status(error.status).json({ error: "INVALID_BODY" });
    return;
  }
  console.error("API request failed", error.cause?.code ?? error.name);
  res.status(500).json({ error: "INTERNAL_ERROR" });
};

export function createApp(db: PostgresJsDatabase, enableEvaluation = false) {
  const app = express();
  app.locals.enableEvaluation = enableEvaluation;
  app.disable("x-powered-by");
  app.use(cors({ origin: process.env.APP_ORIGIN ?? "http://localhost:3000" }));
  app.use(express.json({ limit: "64kb" }));
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "twiggy-api" });
  });
  // A running process may still be waiting for migrations or catalogue seeding.
  app.get("/ready", async (_req, res) => {
    res.set("Cache-Control", "no-store");
    try {
      const [catalogue] = await db.execute(sql`
        select (select count(*) from ${restaurants}) = 120
          and (select count(distinct city) from ${restaurants}) = 6
          and (select count(*) from ${dishes}) = 3000 as ready
      `);
      if (catalogue?.ready === true) {
        res.json({ status: "ready" });
        return;
      }
    } catch {
      // A public probe must not reveal connection details or SQL errors.
    }
    res.status(503).json({ status: "unavailable" });
  });
  app.use("/api", authRoutes(db, enableEvaluation));
  app.use("/api/orders", trackingRoutes(db));
  app.use("/mcp", mcpRoutes(db));
  app.use(handleError);
  return app;
}
