// Hacker News timestamps: the age title carries a UTC stamp without an offset.

const MONTH_NAMES = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];

function parseHackerNewsDate(raw: string): number | null {
  const value = raw.trim();
  const head = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})/.exec(value);
  if (head) return Date.parse(`${head[1]}T${head[2]}Z`);
  // A profile's "created:" label ("<Mon D, YYYY>") is a bare calendar day.
  // Parse it as UTC so the stored timestamp is the same in every timezone
  // (Date.parse would read it as local midnight, one day early in UTC).
  const named = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(value);
  if (named) {
    const month = MONTH_NAMES.indexOf(named[1]!.toLowerCase());
    const day = Number(named[2]);
    const year = Number(named[3]);
    if (month >= 0 && day >= 1 && day <= 31) {
      const at = Date.UTC(year, month, day);
      // Reject impossible calendar days such as "<Mon D>".
      if (new Date(at).getUTCDate() === day) return at;
    }
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
}

export { parseHackerNewsDate };
