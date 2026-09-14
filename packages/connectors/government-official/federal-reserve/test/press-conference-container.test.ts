import { describe, expect, it } from "vitest";

import { classifyFedPressConferenceContainerPage } from "../src/press-conference-container.js";

describe("Federal Reserve Press Conference container path families", () => {
  it.each([
    [
      "fomcpressconf",
      "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260128.htm",
    ],
    [
      "fomcpressconf",
      "https://www.federalreserve.gov/monetarypolicy/fomcpressconf20260128.html",
    ],
    [
      "fomcpresconf",
      "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm",
    ],
    [
      "fomcpresconf",
      "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.html",
    ],
    [
      "fomcpresconf",
      "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20250129.htm",
    ],
  ] as const)(
    "accepts the exact %s production family",
    (pagePathFamily, url) => {
      expect(classifyFedPressConferenceContainerPage(url)).toEqual({
        pagePathFamily,
        safeOfficialPageReference: url,
      });
    },
  );

  it("strips a query from the retained safe reference without using it to match", () => {
    expect(
      classifyFedPressConferenceContainerPage(
        "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm?source=calendar",
      ),
    ).toEqual({
      pagePathFamily: "fomcpresconf",
      safeOfficialPageReference:
        "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm",
    });
    expect(
      classifyFedPressConferenceContainerPage(
        "https://www.federalreserve.gov/monetarypolicy/unrelated.htm?next=/monetarypolicy/fomcpresconf20260318.htm",
      ),
    ).toBeNull();
  });

  it.each([
    "http://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm",
    "https://attacker.example/monetarypolicy/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov:8443/monetarypolicy/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/newsevents/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318-extra.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomcpresconf.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomcpresconf2026MM18.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260230.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomc-special-conf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/../fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/%2e%2e/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/%2f/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/%5c/fomcpresconf20260318.htm",
    "https://www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm#unsafe",
    "https://user:secret@www.federalreserve.gov/monetarypolicy/fomcpresconf20260318.htm",
  ])("rejects a non-allowlisted or unsafe path %s", (url) => {
    expect(classifyFedPressConferenceContainerPage(url)).toBeNull();
  });
});
