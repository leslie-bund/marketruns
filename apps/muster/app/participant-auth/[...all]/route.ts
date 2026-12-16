import { forwardIdentityAuth } from "../../../src/server/identity";

async function handle(request: Request): Promise<Response> {
  return forwardIdentityAuth(request);
}

export const runtime = "nodejs";
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
