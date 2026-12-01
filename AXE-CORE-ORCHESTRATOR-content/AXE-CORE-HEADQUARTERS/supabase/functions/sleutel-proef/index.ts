// sleutel-proef (1 dec 2026): werkt elke markt-data-sleutel van de Trading
// OS-engine echt? Per sleutel één goedkope aanvraag; terug komt alleen
// naam + status + http. Zelfde toegang als sleutel-namen: alleen de eigen
// service-sleutel van dit project (de AXE API op de VPS). De VPS cachet de
// uitslag drie uur, want NewsData en FMP tellen credits.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { alleenServiceSleutel } from "../_shared/alleenServiceSleutel.ts";
import { proefAlles, samengevoegdeEnv } from "./proef.ts";

Deno.serve(async (req) => {
  if (!(await alleenServiceSleutel(req, Deno.env.get("SUPABASE_URL")))) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }
  const { env, via } = samengevoegdeEnv(Deno.env.toObject());
  const keys = await proefAlles(env, (url) => fetch(url, { signal: AbortSignal.timeout(10000) }), via);
  // Alleen naam/status/http in het log: zo is de uitslag in de functielogs na
  // te lezen zonder service-sleutel, en er staat niets geheims in.
  console.log(JSON.stringify({ sleutel_proef: keys.map((k) => `${k.name}=${k.status}${k.http ? `:${k.http}` : ""}`) }));
  return new Response(JSON.stringify({ checked_at: new Date().toISOString(), keys }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
});
