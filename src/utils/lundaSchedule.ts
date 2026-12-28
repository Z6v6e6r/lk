const TEREKHOVO_STUDIO_ID = "6a7a9edc-6869-40ad-a5a1-8a1cdfb746a1";

export function usesLundaSchedule(studioId: string | null, localDay?: string) {
  return studioId === TEREKHOVO_STUDIO_ID && !!localDay && localDay >= "2027-01-01";
}
