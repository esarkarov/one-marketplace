import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const DEFAULT_LANDING_PAGE = "http://localhost:3000";

export const decideProxy = (
  session: { userId: string | null },
  request: NextRequest,
  landingPage: string = process.env.NEXT_PUBLIC_LANDING_PAGE ??
    DEFAULT_LANDING_PAGE,
): NextResponse => {
  if (!session.userId) {
    return NextResponse.redirect(new URL(landingPage, request.url));
  }
  return NextResponse.next();
};
