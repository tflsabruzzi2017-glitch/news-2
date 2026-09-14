export type FedPressConferenceContainerPathFamily =
  | "fomcpressconf"
  | "fomcpresconf";

export interface FedPressConferenceContainerPageClassification {
  readonly pagePathFamily: FedPressConferenceContainerPathFamily;
  readonly safeOfficialPageReference: string;
}

const approvedPathFamilies = [
  {
    pagePathFamily: "fomcpressconf",
    pattern: /^\/monetarypolicy\/fomcpressconf(\d{8})\.html?$/u,
  },
  {
    pagePathFamily: "fomcpresconf",
    pattern: /^\/monetarypolicy\/fomcpresconf(\d{8})\.html?$/u,
  },
] as const;

export function classifyFedPressConferenceContainerPage(
  value: string,
): FedPressConferenceContainerPageClassification | null {
  const withoutQueryOrFragment = value.split(/[?#]/u, 1)[0] ?? "";
  if (/\\|%2f|%5c|%2e/iu.test(withoutQueryOrFragment)) return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "www.federalreserve.gov" ||
      url.port !== "" ||
      url.username !== "" ||
      url.password !== "" ||
      url.hash !== ""
    ) {
      return null;
    }
    for (const family of approvedPathFamilies) {
      const dateToken = family.pattern.exec(url.pathname)?.[1];
      if (dateToken !== undefined && isValidDateToken(dateToken)) {
        url.search = "";
        return {
          pagePathFamily: family.pagePathFamily,
          safeOfficialPageReference: url.href,
        };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function isValidDateToken(value: string): boolean {
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}
