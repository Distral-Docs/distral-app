/**
 * Short dates for a page's versions, oldest first: "Dec 27", with the time added when several
 * versions share a day and the year when it isn't this one.
 */
export function formatVersionTimes(isoTimes: readonly string[], now: Date = new Date(), locale?: string): string[] {
  const days = isoTimes.map((iso) => new Date(iso).toDateString());
  return isoTimes.map((iso, i) => {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return iso;
    const shared = days.filter((day) => day === days[i]).length > 1;
    const day =
      days[i] === now.toDateString()
        ? 'Today'
        : at.toLocaleDateString(locale, {
            month: 'short',
            day: 'numeric',
            ...(at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
          });
    return shared ? `${day}, ${at.toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })}` : day;
  });
}
