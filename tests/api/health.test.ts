import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/health/route";
import { callJson } from "../helpers/call";

describe("GET /api/v1/health", () => {
  it("reports the service and its database as reachable", async () => {
    const { status, body } = await callJson(GET, { url: "/api/v1/health" });

    expect(status).toBe(200);
    expect(body).toEqual({ status: "ok", database: "ok" });
  });
});
