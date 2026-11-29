import { listCatalogApps } from "@/catalog/service";
import { dashboardApiUnauthorized } from "@/auth/request";

export async function GET(request: Request): Promise<Response> {
  const unauthorized = dashboardApiUnauthorized(request);
  if (unauthorized) return unauthorized;
  try {
    return Response.json({ apps: await listCatalogApps() });
  } catch {
    return Response.json(
      { error: "The app catalog could not be loaded." },
      { status: 500 },
    );
  }
}
