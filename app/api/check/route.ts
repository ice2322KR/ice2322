import { check } from "@/lib/sourcecheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const preferredRegion = "icn1";
export const maxDuration = 30;

export async function GET(req: Request) {
  return check(req);
}
