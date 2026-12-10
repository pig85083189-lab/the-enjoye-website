import { readIntroduction, writeIntroduction } from "@/lib/special-activities/introduction-route";

export const GET = (request: Request) => readIntroduction(request, "card");
export const POST = (request: Request) => writeIntroduction(request, "card");
