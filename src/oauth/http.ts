import { OAuthFlowError } from "./service";

export function oauthErrorResponse(error: unknown): Response {
  if (error instanceof OAuthFlowError) {
    return Response.json(
      { error: { code: error.code, message: error.message } },
      { status: error.status },
    );
  }
  // Storage and configuration details can contain paths or secrets.
  return Response.json(
    {
      error: {
        code: "oauth_failed",
        message: "OAuth connection could not be completed.",
      },
    },
    { status: 500 },
  );
}
