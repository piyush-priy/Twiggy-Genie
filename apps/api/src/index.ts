import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";

config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)) });

const app = express();
const port = Number(process.env.PORT ?? 4000);

app.use(cors({ origin: process.env.APP_ORIGIN ?? "http://localhost:3000" }));
app.use(express.json());

app.get("/health", (_request, response) => {
  response.json({ status: "ok", service: "twiggy-api" });
});

app.listen(port, () => {
  console.log(`Twiggy API listening on port ${port}`);
});
