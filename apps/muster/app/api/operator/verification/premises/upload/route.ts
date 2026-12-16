import { handleVerificationUpload } from "../../../../../../src/server/verification";

export function POST(request: Request): Promise<Response> {
  return handleVerificationUpload(request, "premises");
}

export const runtime = "nodejs";
