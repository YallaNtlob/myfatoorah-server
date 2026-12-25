'use strict';

// Yalla Ntlob — Delivery Schedule

const TIME_ZONE = 'Asia/Damascus';
const LEAD_MS = 60 * 60 * 1000;
const STEP_MS = 30 * 60 * 1000;

const formatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  weekday: 'short'
});

function localParts(timestamp) {
  const p = Object.fromEntries(
    formatter.formatToParts(new Date(timestamp))
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value])
  );

  return {
    date: `${p.year}-${p.month}-${p.day}`,
    weekday: p.weekday,
    time: `${p.hour}:${p.minute}`,
    minutes: Number(p.hour) * 60 + Number(p.minute)
  };
}

function nextDate(date) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

function getDeliverySlots(now = Date.now()) {
  const current = Number(now);

  if (!Number.isFinite(current)) {
    throw new TypeError('Invalid current time');
  }

  const today = localParts(current).date;
  const tomorrow = nextDate(today);

  const days = [
    { date: today, label: 'اليوم', slots: [] },
    { date: tomorrow, label: 'غداً', slots: [] }
  ];

  const first =
    Math.ceil((current + LEAD_MS) / STEP_MS) * STEP_MS;

  for (
    let t = first;
    t <= current + 48 * 60 * 60 * 1000;
    t += STEP_MS
  ) {
    const p = localParts(t);

    if (p.date > tomorrow) break;

    const day = days.find(d => d.date === p.date);

    const opening =
      p.weekday === 'Fri' ? 14 * 60 : 11 * 60;

    if (
      !day ||
      p.minutes < opening ||
      p.minutes > 22 * 60 ||
      p.minutes % 30 !== 0
    ) {
      continue;
    }

    day.slots.push({
      value: new Date(t).toISOString(),
      time: p.time
    });
  }

  return {
    timeZone: TIME_ZONE,
    days: days.filter(d => d.slots.length > 0)
  };
}

function validateDeliverySlot(value, now = Date.now()) {
  if (typeof value !== 'string') return null;

  for (const day of getDeliverySlots(now).days) {
    const slot = day.slots.find(s => s.value === value);

    if (slot) {
      return {
        date: day.date,
        time: slot.time,
        value: slot.value,
        timeZone: TIME_ZONE
      };
    }
  }

  return null;
}

module.exports = {
  getDeliverySlots,
  validateDeliverySlot
};
