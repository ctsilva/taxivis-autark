// The Time card: the active query's window (fields, arrows, chart brush) and its recurrent selection (weekday and hour cells).
import { $, S, Show, activeQuery, hooks, queries, timeOf, toInput, tpl } from './state';
import { HOUR, Recurrence, cloneRec, isEmpty, isRecurrent } from './sql';

/** Keep what new queries start from in step with the time just edited. */
export function timeEdited() {
  const q = activeQuery();
  if (q) { tpl.win = { ...q.win }; tpl.rec = cloneRec(q.rec); }
}

/** Show the active query's time in the Time card. */
export function syncTime() {
  const { win } = timeOf();
  $<HTMLInputElement>('#t-start').value = toInput(win.start);
  $<HTMLInputElement>('#t-end').value = toInput(win.end);
  const q = activeQuery();
  $('#time-title').textContent = q && !isEmpty(q) ? `Time of query ${queries.indexOf(q) + 1}` : 'Time';
  $('#time-swatch').style.background = q && !isEmpty(q) ? q.sel.color : 'transparent';
  renderRecurrent();
}

export function setWindow(start: number, end: number) {
  start = Math.max(S.domain[0], start); end = Math.min(S.domain[1], end);
  if (end <= start) return;
  const t = timeOf();
  t.win = { start, end };
  timeEdited();
  syncTime();
  hooks.refresh();
}

export function shiftWindow(direction: 1 | -1) {
  const { win } = timeOf();
  const length = win.end - win.start;
  let start = win.start + direction * S.stepSeconds;
  start = Math.min(Math.max(S.domain[0], start), S.domain[1] - length);
  setWindow(start, start + length);
}

// ---------- recurrent selection ----------
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The stretches of the window that the recurrent selection keeps, for shading the time series. */
export function recurrentBands(): [number, number][] {
  const { win, rec } = timeOf();
  if (!isRecurrent(rec)) return [];
  const out: [number, number][] = [];
  let run: number | null = null;
  for (let t = Math.floor(win.start / HOUR) * HOUR; t < win.end; t += HOUR) {
    const d = new Date(t * 1000);
    const on = rec.days[d.getUTCDay()] && rec.hours[d.getUTCHours()];
    if (on && run === null) run = Math.max(t, win.start);
    if (!on && run !== null) { out.push([run, t]); run = null; }
  }
  if (run !== null) out.push([run, win.end]);
  return out;
}

/** "8-10, 16-19" for the true runs of a flag list. */
export function runs(flags: boolean[], name: (i: number) => string): string {
  const out: string[] = [];
  for (let i = 0; i < flags.length; i++) {
    if (!flags[i]) continue;
    let j = i;
    while (j + 1 < flags.length && flags[j + 1]) j++;
    out.push(j === i ? name(i) : `${name(i)}-${name(j)}`);
    i = j;
  }
  return out.join(', ') || 'none';
}

export function renderRecurrent() {
  const { rec } = timeOf();
  const days = $('#t-days'), hours = $('#t-hours');
  days.replaceChildren(...DAY_NAMES.map((n, i) => cell(n, rec.days[i], 'day', i)));
  hours.replaceChildren(...rec.hours.map((on, i) => cell(i % 3 === 0 ? String(i) : '', on, 'hour', i)));
  $('#rec-summary').textContent = isRecurrent(rec)
    ? `${rec.days.every(Boolean) ? 'every day' : runs(rec.days, i => DAY_NAMES[i])}, ${rec.hours.every(Boolean) ? 'all hours' : runs(rec.hours, i => `${i}h`)}`
    : 'every day, all hours';
}

export function cell(label: string, on: boolean, kind: 'day' | 'hour', index: number): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.dataset.kind = kind; b.dataset.index = String(index);
  b.title = kind === 'hour' ? `${index}:00 to ${index}:59` : DAY_NAMES[index];
  b.setAttribute('aria-pressed', String(on));
  return b;
}

export const PRESETS: Record<string, (r: Recurrence) => void> = {
  all: r => { r.days.fill(true); r.hours.fill(true); },
  weekdays: r => { r.days.forEach((_, i) => { r.days[i] = i >= 1 && i <= 5; }); },
  weekends: r => { r.days.forEach((_, i) => { r.days[i] = i === 0 || i === 6; }); },
  rush: r => { r.hours.forEach((_, i) => { r.hours[i] = (i >= 7 && i <= 9) || (i >= 16 && i <= 18); }); },
  night: r => { r.hours.forEach((_, i) => { r.hours[i] = i >= 22 || i <= 4; }); },
};

/** Click toggles a cell; dragging paints the cells it passes with the new state. One refresh, when the pointer is released. */
export function wireRecurrent() {
  let paint: boolean | null = null;
  const set = (b: HTMLElement, value: boolean) => {
    const i = Number(b.dataset.index);
    (b.dataset.kind === 'day' ? timeOf().rec.days : timeOf().rec.hours)[i] = value;
    b.setAttribute('aria-pressed', String(value));
  };
  const cellOf = (e: PointerEvent) => (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-kind]') ?? null;
  for (const id of ['#t-days', '#t-hours']) {
    $(id).addEventListener('pointerdown', e => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-kind]');
      if (!b) return;
      e.preventDefault();
      paint = b.getAttribute('aria-pressed') !== 'true';
      set(b, paint);
    });
    $(id).addEventListener('pointermove', e => {
      if (paint === null) return;
      const b = cellOf(e);
      if (b && b.parentElement === e.currentTarget) set(b, paint);
    });
  }
  document.addEventListener('pointerup', () => {
    if (paint === null) return;
    paint = null;
    timeEdited();
    renderRecurrent();
    hooks.refresh();
  });
  $('.presets').addEventListener('click', e => {
    const name = (e.target as HTMLElement).closest<HTMLElement>('[data-preset]')?.dataset.preset;
    if (!name) return;
    PRESETS[name](timeOf().rec);
    timeEdited();
    renderRecurrent();
    hooks.refresh();
  });
}
