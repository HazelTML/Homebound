/* HOMEBOUND: owner-only customizable Overview.
   - Checkbox visibility and drag-sort priority are saved in this browser.
   - All six cards, including Prescriptive Analytics and Rental Demand Snapshot, use equal-width columns.
   - Existing card nodes are moved, never copied, preserving event handlers,
     IDs, calculations, and in-progress calendar interactions.
   - The student interface and backend are not changed.
*/
(() => {
  'use strict';
  const VISIBILITY_KEY = 'homebound-owner-overview-visible-v1';
  const ORDER_KEY = 'homebound-owner-overview-order-v1';
  const DEFAULT_ORDER = ['occupancy', 'finance', 'activity', 'schedules', 'prescriptive', 'demand'];

  function initOwnerOverviewPreferences() {
    const root = document.getElementById('tabContentOverview');
    const picker = document.getElementById('hbOverviewFilter');
    const flow = document.getElementById('hbOverviewFlow');
    const orderList = document.getElementById('hbOverviewOrderList');
    if (!root || !picker || !flow || !orderList) return;

    const columns = [...flow.querySelectorAll('[data-hb-overview-column]')];
    const cards = new Map(DEFAULT_ORDER.map(key =>
      [key, root.querySelector(`[data-hb-overview-card="${key}"]`)]));
    const controls = new Map([...orderList.querySelectorAll('[data-hb-overview-item]')]
      .map(node => [node.dataset.hbOverviewItem, node]));
    if (columns.length < 2 || [...cards.values()].some(card => !card)) return;

    let storedVisibility = {};
    let storedOrder = [];
    try {
      const value = JSON.parse(localStorage.getItem(VISIBILITY_KEY) || '{}');
      if (value && typeof value === 'object' && !Array.isArray(value)) storedVisibility = value;
    } catch (_) { /* Browser storage is optional. */ }
    try {
      const value = JSON.parse(localStorage.getItem(ORDER_KEY) || '[]');
      if (Array.isArray(value)) storedOrder = value;
    } catch (_) { /* Use the default order. */ }

    const visible = Object.fromEntries(DEFAULT_ORDER.map(key => [key, storedVisibility[key] !== false]));
    let order = [...new Set(storedOrder.filter(key => DEFAULT_ORDER.includes(key)))];
    order.push(...DEFAULT_ORDER.filter(key => !order.includes(key)));

    const empty = document.getElementById('hbOverviewEmptyState');
    const count = document.getElementById('hbOverviewSelectedCount');
    const compact = window.matchMedia?.('(max-width: 900px)');

    function render() {
      // Sorting the list also sorts the cards in the same priority sequence.
      order.forEach(key => {
        const row = controls.get(key);
        if (!row) return;
        orderList.append(row);
        const check = row.querySelector('[data-hb-overview-toggle]');
        if (check) check.checked = visible[key];
      });

      for (const [key, card] of cards) card.hidden = !visible[key];
      const selected = order.filter(key => visible[key]);
      const singleColumn = Boolean(compact?.matches);
      selected.forEach((key, index) => {
        // On desktop, ranks 1 and 2 head their respective equal-width columns;
        // on mobile, cards follow rank order vertically.
        const target = columns[singleColumn ? 0 : index % columns.length];
        target.append(cards.get(key));
      });
      columns.forEach(column => {
        column.hidden = ![...column.querySelectorAll('[data-hb-overview-card]')]
          .some(card => !card.hidden);
      });
      flow.hidden = selected.length === 0;
      // Never expand a lone card to full width on desktop: preserve card widths.
      flow.classList.remove('hb-overview-single-column');
      if (empty) empty.hidden = selected.length !== 0;
      if (count) count.textContent = `${selected.length} of ${DEFAULT_ORDER.length} shown`;
    }

    function save() {
      try {
        localStorage.setItem(VISIBILITY_KEY, JSON.stringify(visible));
        localStorage.setItem(ORDER_KEY, JSON.stringify(order));
      } catch (_) { /* Preferences still work until the page is closed. */ }
    }

    picker.addEventListener('change', event => {
      const checkbox = event.target.closest('[data-hb-overview-toggle]');
      if (!checkbox || !picker.contains(checkbox)) return;
      const key = checkbox.dataset.hbOverviewToggle;
      if (!DEFAULT_ORDER.includes(key)) return;
      visible[key] = checkbox.checked;
      render();
      save();
    });

    // Only the grip starts sorting. This keeps checkboxes and their labels fully usable.
    const sortStatus = document.getElementById('hbOverviewSortStatus');
    let drag = null;

    function announce(key) {
      const label = controls.get(key)?.querySelector('label span')?.textContent?.trim() || key;
      if (sortStatus) sortStatus.textContent = `${label}, position ${order.indexOf(key) + 1} of ${order.length}`;
    }

    function moveByKeyboard(key, direction) {
      const previous = order.indexOf(key);
      const next = previous + direction;
      if (previous < 0 || next < 0 || next >= order.length) return;
      [order[previous], order[next]] = [order[next], order[previous]];
      render();
      save();
      controls.get(key)?.querySelector('[data-hb-overview-drag]')?.focus({preventScroll:true});
      announce(key);
    }

    // Keyboard alternative also works when touch/mouse dragging is unavailable.
    orderList.addEventListener('keydown', event => {
      const grip = event.target.closest('[data-hb-overview-drag]');
      if (!grip || !orderList.contains(grip)) return;
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const key = grip.closest('[data-hb-overview-item]')?.dataset.hbOverviewItem;
      if (DEFAULT_ORDER.includes(key)) moveByKeyboard(key, event.key === 'ArrowUp' ? -1 : 1);
    });

    function clearDropPreview() {
      for (const row of controls.values()) {
        row.classList.remove('hb-overview-drop-before', 'hb-overview-drop-after');
      }
    }

    function showDropPreview() {
      clearDropPreview();
      if (!drag || !drag.active) return;
      const choices = order.filter(key => key !== drag.key);
      if (!choices.length) return;
      const reference = controls.get(choices[Math.min(drag.dropIndex, choices.length - 1)]);
      reference?.classList.add(drag.dropIndex === choices.length
        ? 'hb-overview-drop-after' : 'hb-overview-drop-before');
    }

    function getDropIndex(clientY) {
      // Compare pointer height with non-dragged row midpoints, even while scrolling.
      const choices = order.filter(key => key !== drag.key);
      let index = 0;
      for (const key of choices) {
        const rect = controls.get(key).getBoundingClientRect();
        if (clientY >= rect.top + rect.height / 2) index++;
      }
      return index;
    }

    function finishDrag(commit) {
      if (!drag) return;
      const session = drag;
      drag = null;
      const {handle, row, key, dropIndex, active, pointerId} = session;
      handle.removeAttribute('aria-grabbed');
      row.style.transform = '';
      row.classList.remove('is-dragging');
      orderList.classList.remove('is-dragging');
      clearDropPreview();
      if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
      if (!commit || !active) return;
      const next = order.filter(item => item !== key);
      next.splice(dropIndex, 0, key);
      if (next.some((item, i) => item !== order[i])) {
        order = next;
        render();
        save();
        announce(key);
      }
      controls.get(key)?.querySelector('[data-hb-overview-drag]')?.focus({preventScroll:true});
    }

    orderList.addEventListener('pointerdown', event => {
      const handle = event.target.closest('[data-hb-overview-drag]');
      if (!handle || !orderList.contains(handle) || drag ||
          (event.pointerType === 'mouse' && event.button !== 0)) return;
      const row = handle.closest('[data-hb-overview-item]');
      const key = row?.dataset.hbOverviewItem;
      if (!DEFAULT_ORDER.includes(key)) return;
      drag = {handle, row, key, pointerId:event.pointerId,
        startY:event.clientY, active:false, dropIndex:order.indexOf(key)};
      handle.setPointerCapture(event.pointerId);
      handle.setAttribute('aria-grabbed', 'true');
    });

    orderList.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const offset = event.clientY - drag.startY;
      if (!drag.active && Math.abs(offset) < 6) return; // Clicks alone do not sort.
      drag.active = true;
      event.preventDefault();
      orderList.classList.add('is-dragging');
      drag.row.classList.add('is-dragging');
      drag.row.style.transform = `translateY(${offset}px)`;
      const listRect = orderList.getBoundingClientRect();
      // Allow reaching entries outside the visible popup when the list overflows.
      if (event.clientY < listRect.top + 25) orderList.scrollTop -= 12;
      else if (event.clientY > listRect.bottom - 25) orderList.scrollTop += 12;
      drag.dropIndex = getDropIndex(event.clientY);
      showDropPreview();
    });

    orderList.addEventListener('pointerup', event => {
      if (drag && event.pointerId === drag.pointerId) finishDrag(true);
    });
    orderList.addEventListener('pointercancel', event => {
      if (drag && event.pointerId === drag.pointerId) finishDrag(false);
    });
    orderList.addEventListener('lostpointercapture', event => {
      if (drag && event.pointerId === drag.pointerId) finishDrag(false);
    });

    document.getElementById('hbOverviewShowAll')?.addEventListener('click', () => {
      for (const key of DEFAULT_ORDER) visible[key] = true;
      render();
      save();
    });

    document.addEventListener('click', event => {
      if (picker.open && !picker.contains(event.target)) picker.open = false;
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && drag) {
        event.preventDefault();
        finishDrag(false);
        return;
      }
      if (event.key === 'Escape' && picker.open) {
        picker.open = false;
        picker.querySelector('summary')?.focus();
      }
    });
    compact?.addEventListener?.('change', render);
    render();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initOwnerOverviewPreferences, {once: true});
  } else initOwnerOverviewPreferences();
})();


/* Rental Demand Snapshot (owner-only).
   Uses real student-authored chat messages in the current Manila calendar month.
   No sample counts, no page-view estimates, no database schema changes.
   The existing render hook allows the snapshot to refresh when the inbox updates. */
(() => {
  'use strict';
  const node = document.getElementById('hbOverviewDemandBars');
  if (!node) return;

  let lastSignature = '';
  let requestNumber = 0;
  const escapeText = value => String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);

  function monthBounds() {
    // Philippine calendar month, including the UTC day before its local start.
    const [year, month] = currentPhilippineDate().slice(0, 7).split('-').map(Number);
    const offset = 8 * 60 * 60 * 1000;
    return {
      start: new Date(Date.UTC(year, month - 1, 1) - offset).toISOString(),
      end: new Date(Date.UTC(year, month, 1) - offset).toISOString()
    };
  }

  function showDemand(rows) {
    const listings = getOwnerListings();
    if (!listings.length) {
      node.innerHTML = '<p class="hb-overview-empty">No properties available to compare.</p>';
      return;
    }
    // Show at most three properties, ordered by recorded student inquiries.
    // If the owner has fewer than three properties, show only those available.
    // Zero-inquiry properties are eligible when fewer than three received inquiries.
    const ranked = listings.map(listing => ({
      id: String(listing.id),
      title: String(listing.title || 'Untitled property'),
      count: rows.get(String(listing.id)) || 0
    })).sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
      .slice(0, 3);

    const maximum = Math.max(1, ranked[0].count);
    node.innerHTML = ranked.map(item => {
      const percentage = Math.round(item.count / maximum * 100);
      const countLabel = item.count === 1 ? 'inquiry' : 'inquiries';
      return `<div class="hb-demand-item">
        <div class="hb-demand-labels">
          <button type="button" class="hb-demand-property" data-hb-demand-listing-id="${escapeText(item.id)}"
            title="Open ${escapeText(item.title)} in My Properties">${escapeText(item.title)}</button>
          <span class="hb-demand-count">${item.count} ${countLabel}</span>
        </div>
        <div class="hb-demand-track" role="img" aria-label="${escapeText(item.title)}: ${item.count} ${countLabel}">
          <span class="hb-demand-fill" style="width: ${percentage}%"></span>
        </div>
      </div>`;
    }).join('');
  }

  async function refresh() {
    const configured = Boolean(HomeboundStore.configured);
    if (configured && !activeOwner) return; // Owner-only data; never query while logged out.

    const conversations = Array.isArray(ownerConversations) ? ownerConversations : [];
    const bounds = monthBounds();
    const signature = [
      configured ? String(activeOwner?.id || '') : 'demo',
      bounds.start,
      // Message updates change a conversation's updated_at/updatedAt.
      ...conversations.map(conv => [
        String(conv.id), String(conv.listing_id || conv.listingId || ''),
        String(conv.updated_at || conv.updatedAt || '')
      ].join(':')).sort()
    ].join('|');
    if (signature === lastSignature) return;
    lastSignature = signature;

    const request = ++requestNumber;
    node.innerHTML = '<p class="hb-overview-empty">Loading recorded student inquiries…</p>';
    const results = new Map();
    const known = new Set(getOwnerListings().map(item => String(item.id)));
    const mapping = new Map(conversations
      .filter(conv => known.has(String(conv.listing_id || conv.listingId || '')))
      .map(conv => [String(conv.id), String(conv.listing_id || conv.listingId)]));

    try {
      if (configured) {
        const ids = Array.from(mapping.keys());
        // Limit the query to this owner's conversations; RLS also applies.
        // Paginate because PostgREST commonly caps responses at 1,000 rows.
        for (let i = 0; i < ids.length; i += 50) {
          const group = ids.slice(i, i + 50);
          for (let offset = 0; ; offset += 1000) {
            const {data, error} = await HomeboundStore.getClient()
              .from('chat_messages')
              .select('id,conversation_id')
              .in('conversation_id', group)
              .eq('sender', 'student')
              .gte('created_at', bounds.start)
              .lt('created_at', bounds.end)
              .order('id', {ascending: true})
              .range(offset, offset + 999);
            if (error) throw error;
            if (request !== requestNumber) return;
            for (const message of (data || [])) {
              const listingId = mapping.get(String(message.conversation_id));
              if (listingId) results.set(listingId, (results.get(listingId) || 0) + 1);
            }
            if (!data || data.length < 1000) break;
          }
        }
      } else {
        // In local demo, use the existing browser-stored conversations.
        for (const conv of demoConversations) {
          const listingId = String(conv.listingId || conv.listing_id || '');
          if (!known.has(listingId)) continue;
          for (const message of (conv.messages || [])) {
            const timestamp = message.created_at || message.createdAt;
            const time = new Date(timestamp).getTime();
            if (message.sender === 'student' && Number.isFinite(time) &&
                time >= Date.parse(bounds.start) && time < Date.parse(bounds.end)) {
              results.set(listingId, (results.get(listingId) || 0) + 1);
            }
          }
        }
      }
      if (request === requestNumber) showDemand(results);
    } catch (error) {
      if (request !== requestNumber) return;
      lastSignature = ''; // Permit a retry on the next inbox refresh.
      console.warn('Rental demand snapshot:', error);
      node.innerHTML = '<p class="hb-overview-empty">Could not load inquiry counts. Refresh the owner dashboard to try again.</p>';
    }
  }

  node.addEventListener('click', event => {
    const button = event.target.closest('[data-hb-demand-listing-id]');
    if (!button || !node.contains(button)) return;
    openPrescriptiveTarget('listings', 'listing', button.dataset.hbDemandListingId);
  });

  // Reuse the existing owner Overview lifecycle without modifying app.js.
  if (typeof window.renderOwnerOverviewDetails === 'function') {
    const previousRender = window.renderOwnerOverviewDetails;
    window.renderOwnerOverviewDetails = function (...args) {
      const output = previousRender.apply(this, args);
      void refresh();
      return output;
    };
  }
})();
