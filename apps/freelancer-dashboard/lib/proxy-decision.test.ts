import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decideProxy } from "./proxy-decision";

const USER_ID = "user_2abcSecretClerkId";
const LANDING = "http://localhost:3000";

const serialize = (response: Response) =>
  JSON.stringify([...response.headers.entries()]);

describe("decideProxy", () => {
  const fetchSpy = vi.fn();
  const logSpies: ReturnType<typeof vi.spyOn>[] = [];

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchSpy);
    for (const method of ["error", "warn", "log", "info", "debug"] as const) {
      logSpies.push(vi.spyOn(console, method).mockImplementation(() => {}));
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchSpy.mockReset();
    logSpies.splice(0).forEach((spy) => spy.mockRestore());
  });

  it("lets a signed-in request through without a network call", () => {
    const request = new NextRequest("http://localhost:3002/jobs");
    const response = decideProxy({ userId: USER_ID }, request, LANDING);

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(serialize(response)).not.toContain(USER_ID);
    logSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  });

  it("redirects a signed-out request to the landing page and logs nothing", () => {
    const request = new NextRequest(
      "http://localhost:3002/contracts?contractId=c-123",
    );
    const response = decideProxy({ userId: null }, request, LANDING);

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${LANDING}/`);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(serialize(response)).not.toContain("c-123");
    logSpies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
  });

  it("does not special-case /api/me any more", () => {
    const request = new NextRequest("http://localhost:3002/api/me");
    const response = decideProxy({ userId: null }, request, LANDING);
    expect(response.headers.get("location")).toBe(`${LANDING}/`);
  });
});
