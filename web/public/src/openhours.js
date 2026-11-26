// Open or closed now, from a place's OpenStreetMap opening_hours tag:
// "open, closes 2 pm", "closed, opens 5 pm", "closed, opens Monday 7 am".
//
// Reads the usual forms: "Mo-Fr 08:00-17:00; Sa 08:00-12:00; Su off",
// "Tu-Th,Su 17:00-21:00; Fr,Sa 17:00-21:30", "24/7", hours past midnight
// ("Mo-Su 10:00-03:30"), and more than one span a day ("11:30-14:00,17:00-21:00").
// Public holiday rules ("PH off") are left aside. Anything else (months,
// dates, sunset) gives null: better to say nothing than to guess.

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "Mo-Fr,Su" -> [0, 1, 2, 3, 4, 6]; null if not plain days. */
function parseDays(text) {
  const days = new Set();
  for (const part of text.split(',')) {
    const m = /^(Mo|Tu|We|Th|Fr|Sa|Su)(?:-(Mo|Tu|We|Th|Fr|Sa|Su))?$/.exec(part.trim());
    if (!m) return null;
    const a = DAYS.indexOf(m[1]);
    const b = m[2] ? DAYS.indexOf(m[2]) : a;
    for (let i = a; ; i = (i + 1) % 7) {
      days.add(i);
      if (i === b) break;
    }
  }
  return [...days];
}

/** "08:00-17:00,18:00-02:00" -> [[480, 1020], [1080, 1560]] (minutes; past midnight runs on); null if not times. */
function parseTimes(text) {
  const out = [];
  for (const part of text.split(',')) {
    const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})\+?$/.exec(part.trim());
    if (!m) return null;
    const start = Number(m[1]) * 60 + Number(m[2]);
    let end = Number(m[3]) * 60 + Number(m[4]);
    if (end <= start) end += 1440; // "10:00-03:30": into the next morning
    out.push([start, end]);
  }
  return out;
}

/** The week: for each day Monday to Sunday, its open spans; null if it can't be read. */
export function parseHours(spec) {
  const text = String(spec || '').trim();
  if (!text) return null;
  if (/^24\/7$/.test(text)) return DAYS.map(() => [[0, 1440]]);
  const week = DAYS.map(() => []);
  let any = false;
  for (let rule of text.split(';')) {
    rule = rule.replace(/"[^"]*"/g, '').trim();
    if (!rule) continue;
    if (/^(PH|SH)\b/.test(rule)) continue; // holidays: left aside
    let m = /^([A-Za-z,\- ]+?)\s+(off|closed)$/i.exec(rule);
    if (m) {
      const days = parseDays(m[1].replace(/\s+/g, ''));
      if (!days) return null;
      for (const d of days) week[d] = [];
      any = true;
      continue;
    }
    m = /^(?:([A-Za-z,\-]+)\s+)?([\d:,\-+ ]+)$/.exec(rule);
    if (!m) return null;
    const days = m[1] ? parseDays(m[1]) : [0, 1, 2, 3, 4, 5, 6];
    const times = parseTimes(m[2].replace(/\s+/g, ''));
    if (!days || !times) return null;
    for (const d of days) week[d] = times; // a later rule for a day replaces an earlier one
    any = true;
  }
  return any ? week : null;
}

/** 420 -> "7 am", 1050 -> "5:30 pm", 0 or 1440 -> "midnight", 720 -> "noon". */
export function clock(minutes) {
  const m = ((minutes % 1440) + 1440) % 1440;
  if (m === 0) return 'midnight';
  if (m === 720) return 'noon';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${h % 12 || 12}${mm ? `:${String(mm).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/**
 * Open or closed at day (0 Monday to 6 Sunday) and minutes past midnight:
 * { open, text } such as { open: true, text: 'open, closes 2 pm' }, or null.
 */
export function openStatus(spec, day, minutes) {
  const week = parseHours(spec);
  if (!week) return null;
  if (week.every((spans) => spans.length === 1 && spans[0][0] === 0 && spans[0][1] >= 1440)) {
    return { open: true, text: 'open 24 hours' };
  }
  // Open now: a span today, or last night's running past midnight.
  const yesterday = (day + 6) % 7;
  const now = week[day].find(([a, b]) => a <= minutes && minutes < b)
    || week[yesterday].filter(([, b]) => b > 1440).map(([a, b]) => [a - 1440, b - 1440]).find(([a, b]) => a <= minutes && minutes < b);
  if (now) return { open: true, text: `open, closes ${clock(now[1])}` };
  // Closed: when it next opens.
  for (let ahead = 0; ahead < 7; ahead++) {
    const d = (day + ahead) % 7;
    const next = week[d].filter(([a]) => ahead > 0 || a > minutes).sort((x, y) => x[0] - y[0])[0];
    if (next) {
      const when = ahead === 0 ? '' : ahead === 1 ? 'tomorrow ' : `${DAY_NAMES[d]} `;
      return { open: false, text: `closed, opens ${when}${clock(next[0])}` };
    }
  }
  return { open: false, text: 'closed' };
}

/** The day (0 Monday) and minutes past midnight now in a time zone ("Australia/Brisbane"), or here. */
export function localNow(zone, date = new Date()) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
      timeZone: zone || undefined, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((p) => [p.type, p.value]));
    const day = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.weekday);
    return { day, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch {
    return { day: (date.getDay() + 6) % 7, minutes: date.getHours() * 60 + date.getMinutes() };
  }
}
