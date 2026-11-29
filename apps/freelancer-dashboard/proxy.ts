import { clerkMiddleware } from "@clerk/nextjs/server";
import { decideProxy } from "./lib/proxy-decision";

export default clerkMiddleware(async (auth, request) =>
  decideProxy(await auth(), request),
);

export const config = {
  matcher: [
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
