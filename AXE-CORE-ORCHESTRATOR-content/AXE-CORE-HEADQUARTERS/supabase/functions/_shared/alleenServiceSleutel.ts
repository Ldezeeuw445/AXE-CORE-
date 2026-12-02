// Is dit een service-sleutel van DIT project? Laat Supabase het zelf zeggen:
// alleen een service-/secret-sleutel mag de auth-beheer-API lezen. Werkt voor
// de oude JWT-vorm en de nieuwe sb_secret_-vorm.
//
// Gedeeld door sleutel-namen en sleutel-proef (1 dec): twee functies die over
// sleutels praten, met één toegangsregel -- anders loopt er vroeg of laat één
// achter en staat de deur van de ander open.
export async function alleenServiceSleutel(req: Request, url: string | undefined): Promise<boolean> {
  const drager = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!drager || !url) return false;
  const headers: Record<string, string> = { apikey: drager };
  if (!drager.startsWith("sb_")) headers.Authorization = `Bearer ${drager}`;
  try {
    const r = await fetch(`${url}/auth/v1/admin/users?per_page=1`, { headers, signal: AbortSignal.timeout(8000) });
    await r.body?.cancel();
    return r.ok;
  } catch {
    return false;
  }
}
