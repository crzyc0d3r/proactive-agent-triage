const HOUR = 3_600_000;
const SLOT = 4 * HOUR;
const kinds = new Set(['urgent', 'task', 'approval', 'update', 'routine']);
const limits = { id: 128, source: 128, kind: 16, topic: 128, title: 240, detail: 2000, step: 1000, at: 24 };
const fields = Object.keys(limits);

export function createState() {
  return { lastSlot: null, items: [], log: [] };
}

function utc(value) {
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?Z$/;
  const time = typeof value === 'string' && iso.test(value) ? Date.parse(value) : NaN;
  // Date.parse alone silently normalizes some impossible calendar dates.
  if (!Number.isFinite(time) || !new Date(time).toISOString().startsWith(value.slice(0, -1))) {
    throw new TypeError('Expected a valid ISO timestamp in UTC ending in Z.');
  }
  return time;
}

function clock(state, now) {
  const time = utc(now);
  if (!Array.isArray(state?.items) || !Array.isArray(state.log) ||
      (state.lastSlot !== null && utc(state.lastSlot) > time) ||
      (state.log.length && utc(state.log.at(-1).at) > time)) {
    throw new RangeError('Invalid state or clock moved backwards.');
  }
  return time;
}

export function nextCheck(now) {
  return new Date((Math.floor(utc(now) / SLOT) + 1) * SLOT).toISOString();
}

function pendingReports(reports, byId, time) {
  if (!Array.isArray(reports)) throw new TypeError('Expected an array of reports.');
  const seen = new Set();
  const pending = [];
  for (const report of reports) {
    for (const key of fields) {
      const value = report?.[key];
      if (typeof value !== 'string' || !value.trim() || value.length > limits[key] ||
          (['id', 'source', 'topic'].includes(key) && value.trim() !== value) ||
          /[\u0000-\u001f\u007f]/.test(value)) {
        throw new TypeError(`Invalid report field ${key}.`);
      }
    }
    if (!kinds.has(report.kind)) throw new TypeError('Unknown report kind.');
    if (seen.has(report.id)) throw new TypeError('Duplicate report ID.');
    seen.add(report.id);
    const previous = byId.get(report.id);
    if (previous && fields.some(key => report[key] !== previous[key])) {
      throw new TypeError('A report changed under an existing ID.');
    }
    if (utc(report.at) <= time && !previous) {
      // Only accept fact fields. A report cannot supply its own lane or rating.
      pending.push(Object.fromEntries(fields.map(key => [key, report[key]])));
    }
  }
  return pending;
}

function stalled(item, time) {
  return item.kind === 'task' && time - utc(item.at) >= HOUR;
}

const stallReason = 'This task has been open for at least an hour.';

function reply({ kind, topic, step }) {
  const lead = {
    urgent: `Thanks for flagging the issue with ${topic}. Let’s act now.`,
    task: `Let’s get ${topic} moving again.`,
    approval: `Before we sign off on ${topic}, please take one more step.`,
    update: `Thanks for the update on ${topic}. Here’s my suggestion.`,
    routine: `Thanks for keeping me posted on ${topic}.`,
  };
  return `${lead[kind]} ${step}`;
}

function classify(report, time, history) {
  if (report.kind === 'urgent') return ['now', 'The reporting agent flagged this as urgent.'];
  if (stalled(report, time)) return ['now', stallReason];
  if (report.kind === 'task') return ['held', 'The task is still within its first hour.'];
  if (report.kind === 'approval') return ['today', 'A decision is waiting for your approval.'];

  const score = history.reduce((sum, item) =>
    item.source === report.source && item.topic === report.topic ? sum + item.rating : sum, 0);
  if (report.kind === 'routine') {
    return score > 0 ? ['today', 'You found similar reports from this source useful.']
                     : ['held', 'Routine activity with no decision required.'];
  }
  return score < 0 ? ['held', 'You rated similar updates from this source as less useful.']
                   : ['today', 'An update to review at your next check-in.'];
}

function trigger(first, manual, scheduled, slot, pending, escalations, time) {
  if (manual) return 'Manual check-in';
  const weekday = slot.getUTCDay() >= 1 && slot.getUTCDay() <= 5;
  if (scheduled && weekday && slot.getUTCHours() === 8) return 'Morning brief';
  if (first) return 'First check-in';
  if (scheduled) return 'Scheduled four-hour check';
  if (pending.some(report => report.kind === 'urgent')) return 'Early check for an urgent report';
  if (escalations.length || pending.some(report => stalled(report, time))) {
    return 'Early check for a stalled task';
  }
  return null;
}

export function gather(state, reports, now, manual = false) {
  if (typeof manual !== 'boolean') throw new TypeError('Expected a boolean manual flag.');
  const time = clock(state, now);
  const slot = new Date(Math.floor(time / SLOT) * SLOT);
  const lastSlot = slot.toISOString();
  const pending = pendingReports(reports, new Map(state.items.map(item => [item.id, item])), time);
  // The local task stays open even if a later source snapshot omits it.
  const escalations = state.items.filter(item => item.lane === 'held' && stalled(item, time));
  const why = trigger(state.lastSlot === null, manual, state.lastSlot !== lastSlot,
                      slot, pending, escalations, time);
  if (!why) return state;

  const log = [...state.log, { at: now, event: 'wake', id: null, detail: why }];
  const items = state.items.map(item => {
    if (item.lane !== 'held' || !stalled(item, time)) return item;
    log.push({ at: now, event: 'stalled', id: item.id, detail: stallReason });
    return { ...item, lane: 'now', reason: stallReason };
  });
  for (const report of pending) {
    const [lane, reason] = classify(report, time, state.items);
    const draft = reply(report);
    items.push({ ...report, lane, reason, draft, rating: 0 });
    log.push({ at: now, event: 'finding', id: report.id, detail: `${lane} — ${reason}` });
  }
  return { lastSlot, items, log };
}

export function act(state, id, action, now) {
  clock(state, now);
  const index = state.items.findIndex(item => item.id === id);
  if (index < 0) throw new RangeError('Unknown finding.');
  const item = state.items[index];
  let change, detail;
  if (action === 'useful' || action === 'unhelpful') {
    const rating = action === 'useful' ? 1 : -1;
    if (item.rating === rating) return state;
    change = { rating };
    detail = rating === 1 ? 'Marked useful.' : 'Marked not useful.';
  } else if (action === 'raise' && item.lane === 'held') {
    detail = 'You moved this finding from Held back to Now.';
    change = { lane: 'now', reason: detail };
  } else if (action === 'approve' && ['now', 'today'].includes(item.lane)) {
    detail = 'You approved the draft locally. Nothing was sent.';
    change = { lane: 'approved', reason: detail };
  } else {
    throw new RangeError('Action unavailable for this finding.');
  }
  const items = state.items.slice();
  items[index] = { ...item, ...change };
  return { ...state, items, log: [...state.log, { at: now, event: action, id, detail }] };
}
