/** Whole minutes as hours text: 90 → "1.5". */
export const minutesToHours = (minutes: number | null) =>
  minutes === null ? '' : String(Math.round((minutes / 60) * 100) / 100);

export const hoursToMinutes = (hours: string) => Math.round(Number(hours) * 60);
