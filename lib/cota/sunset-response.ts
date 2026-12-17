// The server half of lib/cota/sunset.ts, kept apart so client pages that only
// need the switch and the wording do not pull next/server into their bundle.
import { NextResponse } from "next/server";
import { SUNSET_TEXT, VENUE_CLOSED } from "./sunset";

/** 410 Gone: the thing asked for existed and has been withdrawn on purpose. */
export function venueClosedResponse(): NextResponse {
  return NextResponse.json(
    {
      error: VENUE_CLOSED,
      reason: VENUE_CLOSED,
      detail: `${SUNSET_TEXT.en.body} Nothing was sent and nothing was spent.`,
    },
    { status: 410 },
  );
}
