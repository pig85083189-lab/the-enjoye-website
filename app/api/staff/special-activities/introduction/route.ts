import { readIntroduction, writeIntroduction } from "@/lib/special-activities/introduction-route";

export const GET = (request: Request) => readIntroduction(request, "activity");
export const POST = (request: Request) => writeIntroduction(request, "activity");
