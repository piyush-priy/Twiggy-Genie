import { Genie } from "@/components/Genie";

export default function Home() {
  // Only expose the public HTTPS origin, never credentials, query strings or paths.
  const api = process.env.API_ORIGIN ? new URL(process.env.API_ORIGIN) : null;
  const wakeUrl = api?.protocol === "https:" ? api.origin + "/health" : undefined;
  return <Genie wakeUrl={wakeUrl} />;
}
