export interface UtcMonthPeriod {
  start: Date;
  end: Date;
}

export function getUtcMonthPeriod(referenceDate: Date): UtcMonthPeriod {
  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();

  return {
    start: new Date(Date.UTC(year, month, 1, 0, 0, 0, 0)),
    end: new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0)),
  };
}
