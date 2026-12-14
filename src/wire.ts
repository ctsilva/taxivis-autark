// Wires the page's buttons and fields to the state.
import { MapEvent } from '@urban-toolkit/autk-map';
import { PICK_LAYER } from './config';
import { $, S, activeQuery, fromInput, hooks, newQuery, queries, setStatus, timeOf } from './state';
import { fitManhattan } from './mapview';
import { saveState } from './link';
import { setWindow, shiftWindow, syncTime } from './timecard';
import { clearQueries, removeQuery, toggleHood, undo } from './selection';
import { RANGE_MAX, readRange, render, renderQueries, renderRole, renderTools } from './panels';
import { ATTRS, isEmpty } from './sql';
import { exportCsv } from './engine';
import { setSplit } from './multiples';

export function wireControls() {
  S.map.events.on(MapEvent.CLICK, ({ selection, layerId }) => {
    if (layerId !== PICK_LAYER || selection.length === 0) return;
    // The map keeps its own flat-color highlight; drop it, the query layers show the choice.
    S.map.setSelection(PICK_LAYER, []);
    toggleHood(selection[selection.length - 1]);
  });
  $('#queries').addEventListener('click', e => {
    const t = e.target as HTMLElement;
    const rm = t.closest<HTMLElement>('[data-remove]');
    if (rm) {
      const q = queries.find(x => x.id === Number(rm.dataset.remove));
      if (q) removeQuery(q);       // asks for the redraw itself
      return;
    }
    const row = t.closest<HTMLElement>('.query');
    if (row) {
      S.activeId = Number(row.dataset.id);
      const q = activeQuery();
      if (q) { S.role = q.role; renderRole(); }
      syncTime();
      render();
      saveState();
    }
  });
  $('#new-query').addEventListener('click', () => { newQuery(); syncTime(); renderQueries(); saveState(); });
  $('#undo').addEventListener('click', undo);
  $('#clear-queries').addEventListener('click', clearQueries);
  document.addEventListener('keydown', e => { if (e.key === 'Shift') S.shiftDown = true; });
  document.addEventListener('keyup', e => { if (e.key === 'Shift') S.shiftDown = false; });
  window.addEventListener('blur', () => { S.shiftDown = false; });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      // first drop a shape being drawn, then leave the drawing tool, then clear the queries
      if (S.drawer.cancel()) return;
      if (S.drawer.tool !== 'none') { S.drawer.setTool('none'); renderTools(); return; }
      clearQueries();
    } else if ((e.key === 'z' || e.key === 'Z') && (e.metaKey || e.ctrlKey) && !(e.target instanceof HTMLInputElement)) {
      e.preventDefault(); undo();
    }
  });
  $('#reset-view').addEventListener('click', fitManhattan);

  $<HTMLInputElement>('#t-start').addEventListener('change', e => setWindow(fromInput((e.target as HTMLInputElement).value), timeOf().win.end));
  $<HTMLInputElement>('#t-end').addEventListener('change', e => setWindow(timeOf().win.start, fromInput((e.target as HTMLInputElement).value)));
  $('#t-prev').addEventListener('click', () => shiftWindow(-1));
  $('#t-next').addEventListener('click', () => shiftWindow(1));
  $<HTMLSelectElement>('#t-step').addEventListener('change', e => { S.stepSeconds = Number((e.target as HTMLSelectElement).value); });
  $('#t-all').addEventListener('click', () => setWindow(S.domain[0], S.domain[1]));
  $<HTMLInputElement>('#estimate').addEventListener('change', e => { S.estimate = (e.target as HTMLInputElement).checked; render(); });

  // A dataset is a different table, so changing it starts the page again on that dataset (the old queries do not carry over).
  const data = $<HTMLSelectElement>('#dataset');
  data.innerHTML = S.datasets.map(d => `<option value="${d.id}">${d.label}</option>`).join('');
  data.value = S.dataset.id;
  data.addEventListener('change', () => { location.hash = `#data=${data.value}`; location.reload(); });

  const sel = $<HTMLSelectElement>('#attr');
  sel.innerHTML = Object.entries(ATTRS).map(([k, a]) => `<option value="${k}">${a.label}</option>`).join('');
  sel.addEventListener('change', () => { S.attr = sel.value; S.brush = null; hooks.refresh(); });
  $('#clear-brush').addEventListener('click', () => { S.brush = null; hooks.refresh(); });
  // The brushed box's attribute range becomes a range of the active query (its hours are not kept: that is the recurrent
  // selection's job), and the brush is cleared, since the query now does what it did.
  $('#brush-to-range').addEventListener('click', () => {
    const q = activeQuery();
    if (!q || isEmpty(q) || !S.brush) return;
    q.ranges = { ...(q.ranges ?? {}), [S.attr]: [Math.max(-RANGE_MAX, S.brush.v0), Math.min(RANGE_MAX, S.brush.v1)] };
    S.brush = null;
    hooks.refresh();
  });
  $('#ranges').addEventListener('change', e => {
    const attr = (e.target as HTMLElement).dataset.attr;
    if (attr) readRange(attr);
  });

  const measure = $<HTMLSelectElement>('#measure');
  measure.innerHTML = [['count', 'Trips per hour'], ...Object.entries(ATTRS).map(([k, a]) => [k, `Mean ${a.label.charAt(0).toLowerCase()}${a.label.slice(1)}`])]
    .map(([k, label]) => `<option value="${k}">${label}</option>`).join('');
  measure.value = S.measure;
  measure.addEventListener('change', () => { S.measure = measure.value; hooks.refresh(); });

  $('#open-multiples').addEventListener('click', () => setSplit(S.split === 'off' ? 'day' : 'off'));
  $('#close-multiples').addEventListener('click', () => setSplit('off'));
  $('#mm-split').addEventListener('click', e => {
    const split = (e.target as HTMLElement).closest<HTMLElement>('[data-split]')?.dataset.split;
    if (split === 'day' || split === 'query') setSplit(split);
  });

  $('#export-csv').addEventListener('click', async () => {
    setStatus('Exporting...');
    try {
      const { text, rows, truncated } = await exportCsv(id => S.hoodNames[id - 1] ?? '');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
      a.download = `taxivis-${S.dataset.id}.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      setStatus(`Exported ${rows.toLocaleString('en-US')} trips${truncated ? ' (the first ones only: the export stops at 250,000)' : ''}.`);
    } catch (err) {
      setStatus('Export failed: ' + (err instanceof Error ? err.message : String(err)), true);
    }
  });
  window.addEventListener('resize', () => render());
}
