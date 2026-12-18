const BUSINESS_TIME_ZONE = 'Asia/Kolkata';
const BUSINESS_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const dateFormatter = new Intl.DateTimeFormat('en', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function getBusinessDate(instant = new Date()) {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new TypeError('A valid Date is required.');
  }

  const parts = Object.fromEntries(
    dateFormatter
      .formatToParts(instant)
      .filter((part) => part.type !== 'literal')
      .map(({ type, value }) => [type, value]),
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isValidBusinessDate(value) {
  if (typeof value !== 'string' || !BUSINESS_DATE_PATTERN.test(value)) {
    return false;
  }

  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    !Number.isNaN(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

module.exports = {
  BUSINESS_TIME_ZONE,
  getBusinessDate,
  isValidBusinessDate,
};
