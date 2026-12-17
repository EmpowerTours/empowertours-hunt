import { describe, expect, it } from "vitest";
import { refusalText } from "./denial-text";
import { PERPL_CLOSED_TO_NEW_ORDERS, SUNSET_TEXT, VENUE_CLOSED } from "./sunset";
import { venueClosedResponse } from "./sunset-response";

describe("Perpl sunset", () => {
  it("is on", () => {
    expect(PERPL_CLOSED_TO_NEW_ORDERS).toBe(true);
  });

  it("refuses with 410 and says nothing was spent", async () => {
    const res = venueClosedResponse();
    expect(res.status).toBe(410);
    const body = await res.json();
    expect(body.reason).toBe(VENUE_CLOSED);
    expect(body.detail).toContain("Nothing was sent and nothing was spent");
  });

  it("tells the hunter in both languages that closing still works", () => {
    expect(SUNSET_TEXT.en.body).toContain("still close a position");
    expect(SUNSET_TEXT.es.body).toContain("cerrar una posición");
    expect(refusalText("venue_closed", "es")).toContain("No se envió nada");
    expect(refusalText("venue_closed", "en")).toContain("31 January 2027");
  });
});
