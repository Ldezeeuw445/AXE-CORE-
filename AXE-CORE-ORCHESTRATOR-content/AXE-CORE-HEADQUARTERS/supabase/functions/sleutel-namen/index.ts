// Keys per app (Luka 20 nov: "raar dat AXE de terminals van de VPS'en heeft
// maar de secrets niet kan zien"). Geeft de NAMEN van de edge-geheimen van dit
// project terug, nooit een waarde. Alleen voor wie de eigen service-sleutel van
// dit project meestuurt (de AXE API voor Companion, de NorthSea MCP voor
// Commodities) -- er wordt dus geen sleutel naar een andere plek gekopieerd.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { alleenServiceSleutel } from "../_shared/alleenServiceSleutel.ts";

// Wat Supabase zelf klaarzet is geen geheim van Luka.
const SYSTEEM = /^(SUPABASE_|DENO_|SB_|HOME$|PATH$|HOSTNAME$|PWD$|LANG$|TZ$|EDGE_|WORKER_)/;

Deno.serve(async (req) => {
  if (!(await alleenServiceSleutel(req, Deno.env.get("SUPABASE_URL")))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }
  const namen = Object.keys(Deno.env.toObject()).filter((n) => !SYSTEEM.test(n)).sort();
  return new Response(JSON.stringify({ names: namen }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
});
