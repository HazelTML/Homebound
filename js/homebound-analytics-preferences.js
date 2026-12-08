/* HOMEBOUND — owner Analytics card visibility and Filter-menu reordering preferences.
 * Moves EXISTING card elements, preserving their charts, IDs, data and actions.
 * Layout preferences are browser-local. No Supabase change required.
 */
(() => {
  'use strict';
  const STORAGE_KEY = 'homebound-owner-analytics-layout-v1';
  const KEYS = ['inquiries', 'payments', 'forecast', 'performance', 'moveouts'];
  const LABELS = {
    inquiries:'Student Inquiries',
    payments:'Rent Payment Status by Property',
    forecast:'Monthly Rent Forecast',
    performance:'Property Performance',
    moveouts:'Upcoming Move-outs'
  };

  function init() {
    const root = document.getElementById('tabContentAnalytics');
    const picker = document.getElementById('hbAnalyticsFilter');
    const list = document.getElementById('hbAnalyticsOrderList');
    const flow = document.getElementById('hbAnalyticsMasonry');
    if (!root || !picker || !list || !flow) return;
    const columns = [...flow.querySelectorAll('[data-hb-analytics-column]')];
    const cards = new Map(KEYS.map(key => [key, flow.querySelector(`[data-hb-analytics-card="${key}"]`)]));
    if (columns.length !== 2 || [...cards.values()].some(card => !card)) return;
    const count = document.getElementById('hbAnalyticsSelectedCount');
    const empty = document.getElementById('hbAnalyticsEmptyState');
    const status = document.getElementById('hbAnalyticsSortStatus');
    const small = window.matchMedia?.('(max-width: 1000px)');
    const rows = new Map();

    let saved = {};
    try {
      const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) saved = value;
    } catch (_) { /* Keep defaults when storage is disabled. */ }
    const hidden = saved.hidden && typeof saved.hidden === 'object' ? saved.hidden : {};
    let order = Array.isArray(saved.order)
      ? [...new Set(saved.order.filter(key => KEYS.includes(key)))]
      : [];
    order.push(...KEYS.filter(key => !order.includes(key)));
    const visible = Object.fromEntries(KEYS.map(key => [key, hidden[key] !== true]));

    // Static, internal labels only: no tenant data is injected into HTML here.
    for (const key of KEYS) {
      const row = document.createElement('div');
      row.className = 'hb-analytics-filter-item';
      row.dataset.hbAnalyticsItem = key;
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.hbAnalyticsToggle = key;
      checkbox.checked = visible[key];
      const name = document.createElement('span');
      name.textContent = LABELS[key];
      label.append(checkbox, name);
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'hb-analytics-filter-grip';
      handle.dataset.hbAnalyticsMenuGrip = key;
      handle.setAttribute('title', 'Drag to rearrange cards');
      handle.setAttribute('aria-label', `Reorder ${LABELS[key]}: drag or use arrow keys`);
      handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
      handle.innerHTML = '<i class="fa-solid fa-grip-vertical" aria-hidden="true"></i>';
      row.append(label, handle);
      list.append(row);
      rows.set(key, row);
    }

    function persist() {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({
          order, hidden: Object.fromEntries(KEYS.map(key => [key, !visible[key]]))
        }));
      } catch (_) { /* Sorting still works this session. */ }
    }

    function chartResize() {
      requestAnimationFrame(() => {
        try {
          if (typeof reportCharts !== 'undefined' && Array.isArray(reportCharts)) {
            for (const chart of reportCharts) chart?.resize?.();
          }
          if (typeof hbForecastChart !== 'undefined') hbForecastChart?.resize?.();
        } catch (_) { /* Chart.js is optional; reporting data remains available. */ }
      });
    }

    function render() {
      for (const key of order) {
        const row = rows.get(key);
        list.append(row);
        row.querySelector('input').checked = visible[key];
        cards.get(key).hidden = !visible[key];
      }
      const selected = order.filter(key => visible[key]);
      const compact = Boolean(small?.matches);
      selected.forEach((key, index) => {
        // The Filter menu sets the order; no chart is cloned.
        columns[compact ? 0 : index % 2].append(cards.get(key));
      });
      columns.forEach(column => {
        column.hidden = ![...column.querySelectorAll('[data-hb-analytics-card]')]
          .some(card => !card.hidden);
      });
      flow.hidden = selected.length === 0;
      if (empty) empty.hidden = selected.length !== 0;
      if (count) count.textContent = `${selected.length} of ${KEYS.length} shown`;
      chartResize();
    }

    function announce(key) {
      if (status) status.textContent = `${LABELS[key]}, position ${order.indexOf(key)+1} of ${order.length}`;
    }
    function commit(next, key) {
      if (next.length !== KEYS.length || new Set(next).size !== KEYS.length) return;
      if (next.every((value,i) => value === order[i])) return;
      order = next;
      render();
      persist();
      announce(key);
    }
    function moveByKeyboard(key, increment) {
      const sequence = [...order];
      const from = sequence.indexOf(key);
      const to = from + increment;
      if (from < 0 || to < 0 || to >= sequence.length) return;
      [sequence[from],sequence[to]] = [sequence[to],sequence[from]];
      commit(sequence, key);
      rows.get(key)?.querySelector('[data-hb-analytics-menu-grip]')?.focus({preventScroll:true});
    }

    picker.addEventListener('change', event => {
      const input = event.target.closest('[data-hb-analytics-toggle]');
      if (!input || !picker.contains(input)) return;
      const key = input.dataset.hbAnalyticsToggle;
      if (!KEYS.includes(key)) return;
      visible[key] = input.checked;
      render();
      persist();
    });
    document.getElementById('hbAnalyticsShowAll')?.addEventListener('click', () => {
      KEYS.forEach(key => { visible[key] = true; });
      render(); persist();
    });

    // Reorder with pointer/pen/touch in the filter menu, matching the Overview grip UX.
    let menuDrag = null;
    function clearMenuPreview() {
      for (const row of rows.values()) row.classList.remove('hb-analytics-drop-before','hb-analytics-drop-after','is-dragging');
    }
    function finishMenuDrag(commitChange) {
      if (!menuDrag) return;
      const drag = menuDrag;
      menuDrag = null;
      const {handle,key,pointerId,active,index} = drag;
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      handle.removeAttribute('aria-grabbed');
      list.classList.remove('is-dragging');
      clearMenuPreview();
      if (commitChange && active) {
        const next = order.filter(item => item !== key);
        next.splice(index,0,key);
        commit(next,key);
      }
      rows.get(key)?.querySelector('[data-hb-analytics-menu-grip]')?.focus({preventScroll:true});
    }
    list.addEventListener('pointerdown', event => {
      const handle = event.target.closest('[data-hb-analytics-menu-grip]');
      if (!handle || menuDrag || (event.pointerType === 'mouse' && event.button !== 0)) return;
      const key=handle.dataset.hbAnalyticsMenuGrip;
      if (!KEYS.includes(key)) return;
      menuDrag={handle,key,pointerId:event.pointerId,startY:event.clientY,active:false,index:order.indexOf(key)};
      handle.setPointerCapture(event.pointerId);
      handle.setAttribute('aria-grabbed','true');
    });
    list.addEventListener('pointermove', event => {
      if (!menuDrag || menuDrag.pointerId !== event.pointerId) return;
      const offset=event.clientY-menuDrag.startY;
      if (!menuDrag.active && Math.abs(offset)<6) return;
      menuDrag.active=true; event.preventDefault();
      list.classList.add('is-dragging');
      const bounds=list.getBoundingClientRect();
      if (event.clientY<bounds.top+24) list.scrollTop-=10;
      if (event.clientY>bounds.bottom-24) list.scrollTop+=10;
      const remaining=order.filter(k=>k!==menuDrag.key);
      let index=0;
      for (const key of remaining) {
        const rect=rows.get(key).getBoundingClientRect();
        if (event.clientY >= rect.top+rect.height/2) index++;
      }
      menuDrag.index=index;
      clearMenuPreview();
      rows.get(menuDrag.key).classList.add('is-dragging');
      const ref=rows.get(remaining[Math.min(index,remaining.length-1)]);
      ref?.classList.add(index===remaining.length?'hb-analytics-drop-after':'hb-analytics-drop-before');
    });
    list.addEventListener('pointerup',event=>{if(menuDrag?.pointerId===event.pointerId)finishMenuDrag(true);});
    list.addEventListener('pointercancel',event=>{if(menuDrag?.pointerId===event.pointerId)finishMenuDrag(false);});
    list.addEventListener('lostpointercapture',event=>{if(menuDrag?.pointerId===event.pointerId)finishMenuDrag(false);});
    list.addEventListener('keydown', event => {
      const grip=event.target.closest('[data-hb-analytics-menu-grip]');
      if (!grip || !['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      moveByKeyboard(grip.dataset.hbAnalyticsMenuGrip,event.key==='ArrowUp'?-1:1);
    });

    document.addEventListener('click',event=>{
      if (picker.open && !picker.contains(event.target)) picker.open=false;
    });
    document.addEventListener('keydown',event=>{
      if (event.key!=='Escape') return;
      if (menuDrag){event.preventDefault();finishMenuDrag(false);}
      else if(picker.open){picker.open=false;picker.querySelector('summary')?.focus();}
    });
    small?.addEventListener?.('change',render);
    render();
  }

  if (document.readyState==='loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
})();