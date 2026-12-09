
/* A consistent, site-native confirmation dialog (never the browser's 127.0.0.1 popup).
   It supports confirmations even while another HOMEBOUND management modal is open.
   All text is assigned with textContent to avoid interpreting user-entered names as HTML. */
let hbConfirmActive = false;
function homeboundConfirm({ title = 'Confirm action', message = '', confirmLabel = 'Continue', tone = 'danger' } = {}) {
    const overlay = document.getElementById('hbConfirmOverlay');
    const panel = document.getElementById('hbConfirmPanel');
    if (!overlay || !panel) return Promise.resolve(false); // Never perform a destructive action without approval.
    if (hbConfirmActive) return Promise.resolve(false);
    hbConfirmActive = true;
    const previousFocus = document.activeElement;
    panel.dataset.tone = tone === 'danger' ? 'danger' : 'warning';
    document.getElementById('hbConfirmTitle').textContent = title;
    document.getElementById('hbConfirmMessage').textContent = message;
    document.getElementById('hbConfirmProceed').textContent = confirmLabel;
    document.getElementById('hbConfirmIcon').className =
        `fa-solid ${tone === 'danger' ? 'fa-trash-can' : 'fa-circle-exclamation'}`;
    const proceed = document.getElementById('hbConfirmProceed');
    const cancel = document.getElementById('hbConfirmCancel');
    const close = document.getElementById('hbConfirmClose');
    overlay.hidden = false;
    return new Promise(resolve => {
        let finished = false;
        const finish = approved => {
            if (finished) return;
            finished = true;
            overlay.hidden = true;
            hbConfirmActive = false;
            proceed.removeEventListener('click', onProceed);
            cancel.removeEventListener('click', onCancel);
            close.removeEventListener('click', onCancel);
            document.removeEventListener('keydown', onKeydown, true);
            if (previousFocus?.isConnected && typeof previousFocus.focus === 'function') {
                previousFocus.focus({preventScroll: true});
            }
            resolve(approved);
        };
        const onProceed = () => finish(true);
        const onCancel = () => finish(false);
        const onKeydown = event => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopImmediatePropagation();
                finish(false);
            } else if (event.key === 'Tab') {
                // The three visible buttons make a small focus loop inside the dialog.
                const order = [close, cancel, proceed];
                const at = order.indexOf(document.activeElement);
                if (event.shiftKey && at <= 0) {
                    event.preventDefault();
                    proceed.focus();
                } else if (!event.shiftKey && at === order.length - 1) {
                    event.preventDefault();
                    close.focus();
                }
            }
        };
        proceed.addEventListener('click', onProceed);
        cancel.addEventListener('click', onCancel);
        close.addEventListener('click', onCancel);
        document.addEventListener('keydown', onKeydown, true);
        cancel.focus({preventScroll: true}); // Default focus is the safe action.
    });
}

/* Homebound application: original UI functions retained and extended. */
/* App state. Sample records are used only in demo mode. */
let currentPortal = 'student';
let activeUserHold = null; // Selected hold in the details modal (legacy compatibility).
let studentHolds = []; // Multiple independent holds per student browser.
let hiddenHoldStatuses = {}; // Dismiss only the status that the student has seen.
let holdStatusPollBusy = false;
let holdStatusTimer = null;
let activeDormViewing = null;
let selectedRoomIndex = 0;
let dormsData = JSON.parse(JSON.stringify(sampleDormsData));
let activeOwner = null;
let demoOwnerAuthenticated = false;
let editingListingId = null;
let expandedOwnerListingId = null; // Selected property in the landlord room-management modal.
let roomEditorSerial = 0;
let studentChatListingId = null;
let studentChatToken = null;
let studentConversationId = null;
let demoConversations = [];
// Local preview has no Supabase chat storage: keep both sides' conversations on this browser.
// Live chats remain in Supabase and are never copied into browser storage.
const HB_DEMO_CHAT_HISTORY_KEY = 'homebound-preview-chat-history-v1';
function restoreDemoConversations() {
    if (HomeboundStore.configured) return;
    try {
        const saved = JSON.parse(localStorage.getItem(HB_DEMO_CHAT_HISTORY_KEY) || '[]');
        if (Array.isArray(saved)) demoConversations = saved.filter(c =>
            c && typeof c.id === 'string' && typeof c.listingId === 'string' && Array.isArray(c.messages));
    } catch (err) { console.warn('Could not restore local preview messages:', err); }
}
function saveDemoConversations() {
    if (HomeboundStore.configured) return;
    try { localStorage.setItem(HB_DEMO_CHAT_HISTORY_KEY, JSON.stringify(demoConversations)); }
    catch (err) { console.warn('Local preview messages could not be saved. Browser storage may be full:', err); }
}
// Both human chats and AI chats use the actual message time, shown in Philippine time.
function hbChatTimestamp(value) {
    if (!value) return 'Date/time unavailable';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Date/time unavailable' :
        new Intl.DateTimeFormat('en-PH', { timeZone:'Asia/Manila', year:'numeric', month:'short', day:'numeric',
            hour:'numeric', minute:'2-digit', hour12:true }).format(date);
}
function hbTimeElement(value, className='') {
    const iso = value && !Number.isNaN(new Date(value).getTime()) ? new Date(value).toISOString() : '';
    return `<time class="${className}"${iso ? ` datetime="${escHtml(iso)}"` : ''}>${escHtml(hbChatTimestamp(value))}</time>`;
}
let ownerConversations = [];
let ownerConversationId = null;
let ownerHolds = [];
// Local sample rooms can already show '2 beds left' without tenant identities.
// Preserve that sample occupancy while assigning additional demo renters.
const samplePreExistingOccupancy = Object.fromEntries(sampleDormsData.flatMap(d =>
    d.rooms.map(r => {
        const total = /bedspace|beds?/i.test(r.capacity) ? Number((r.capacity.match(/\d+/) || [1])[0]) : 1;
        const matched = String(r.status).match(/(\d+)\s+beds?\s+left/i);
        return [JSON.stringify([d.id,r.name]), matched ? Math.max(0,total-Number(matched[1])) : 0];
    })));
let tenantRecords = []; // Owner-confirmed rentals, never created by a student hold alone.
let rentRecords = []; // Generated monthly due dates, paid/unpaid records.
let pendingRentalHoldId = null;
let ownerRentLoadInProgress = false;
let liveChatRefreshTimer = null;
let ownerRefreshTimer = null;
let aiContext = null;
let aiChatRenderVersion = 0; // Each opening starts a fresh, unsaved AI conversation.
let reportCharts = [];
const imageTypes = ['image/jpeg', 'image/png', 'image/webp'];
const FALLBACK_IMAGE = 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%22800%22 height=%22500%22 viewBox=%220 0 800 500%22%3E%3Crect width=%22800%22 height=%22500%22 fill=%22%23e2e8f0%22/%3E%3Cpath d=%22M280 305l85-95 72 77 46-44 95 101H280Z%22 fill=%22%2394a3b8%22/%3E%3Ccircle cx=%22390%22 cy=%22175%22 r=%2230%22 fill=%22%2394a3b8%22/%3E%3Ctext x=%22400%22 y=%22415%22 text-anchor=%22middle%22 fill=%22%23475569%22 font-size=%2224%22 font-family=%22sans-serif%22%3EPhoto not available%3C/text%3E%3C/svg%3E';
let studentInboxTimer = null;
let studentInboxRecords = [];
let studentInboxBusy = false;
function onImageLoadError(image) {
    image.onerror = null;
    image.src = FALLBACK_IMAGE;
}
function displayBedSlots(room) {
    if (Array.isArray(room?.beds) && room.beds.length) return room.beds;
    const fallback = /bedspace|beds?/i.test(String(room?.capacity || ''))
        ? Number((String(room?.capacity || '').match(/\d+/) || [1])[0]) : 1;
    const total = Math.max(1, Math.min(100, Number(room?.totalCapacity) || fallback));
    const match = String(room?.status || '').match(/(\d+)\s+beds?\s+left/i);
    const available = match ? Math.min(total, Number(match[1])) : isRoomAvailable(room?.status ?? 'Available') ? total : 0;
    return Array.from({length:total}, (_, i) => ({
        id: `bed-${i+1}`, status: i < available ? 'Available' : 'Unavailable'
    }));
}
function syncBedCountStatus(room) {
    const beds = displayBedSlots(room);
    room.totalCapacity = beds.length;
    room.beds = beds;
    const free = beds.filter(b => b.status === 'Available').length;
    room.status = free ? `Available (${free} ${free===1?'bed':'beds'} left)` : 'Full / Occupied';
    return free;
}
function bedActionParams(...values) {
    return values.map(x => escHtml(JSON.stringify(x))).join(',');
}

const ROOM_AMENITIES = ['Wi-Fi', 'Aircon', 'Study Desk', 'Private Bathroom', 'Shared Bathroom',
    'Laundry Area', 'Kitchen', 'CCTV / Security', 'Personal Locker', 'Parking'];

function escHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
}
function safeImageUrl(value) {
    try {
        const url = new URL(String(value || ''), window.location.href);
        if (url.protocol === 'https:' || (url.protocol === 'blob:' && url.origin === window.location.origin) || (['localhost','127.0.0.1'].includes(url.hostname) && url.protocol === 'http:') || /^data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+$/i.test(String(value || ''))) {
            return escHtml(url.href);
        }
    } catch (_) { /* use fallback */ }
    return FALLBACK_IMAGE;
}
function isRoomAvailable(status) {
    return /available/i.test(String(status)) && !/unavailable/i.test(String(status));
}
function validListingId(id) {
    return /^[a-zA-Z0-9-]{1,64}$/.test(String(id));
}
function refreshListingViews() {
    applyFilters();
    if (currentPortal === 'owner') renderAdminListings();
    reconcileOpenListingEditor();
    if (activeDormViewing) {
        const newer = dormsData.find(d => d.id === activeDormViewing.id);
        if (!newer) {
            activeDormViewing = null;
            closeModal('modalBedspaceViewer');
        } else {
            activeDormViewing = newer;
            selectedRoomIndex = Math.min(selectedRoomIndex, newer.rooms.length - 1);
            if (selectedRoomIndex >= 0) {
                renderRoomDetails();
                renderRoomSelectorList();
            }
        }
    }
}
async function loadListings() {
    if (!HomeboundStore.configured) return;
    try {
        const loaded = await HomeboundStore.list();
        dormsData = loaded;
        dormsData.forEach(d => d.rooms.forEach(syncBedCountStatus));
        document.getElementById('connectionStatus').textContent = 'Supabase connected';
        document.getElementById('listingSourceText').textContent = 'Live property listings updated by approved landlords';
        refreshListingViews();
    } catch (err) {
        document.getElementById('connectionStatus').textContent = 'Supabase error';
        showToast(`Could not load Supabase listings: ${err.message}`, 'error');
        // Never pass off sample listings as live information when the connection fails.
    }
}
/* ==========================================================================
   INITIALIZATION & MAP INTEGRATION
   ========================================================================== */

let leafletMap = null;
let mapMarkers = [];
let listingPinMap = null;
let listingPinMarker = null;
let listingDraftCoordinates = null;

document.addEventListener('error', event => {
    if (event.target instanceof HTMLImageElement) onImageLoadError(event.target);
}, true);

window.onload = async function() {
    if (await hbOpenScannedRental()) return;
    // Map assets are hosted by third parties: initialize asynchronously so a blocked CDN
    // cannot prevent listings, holds, or messages from loading.
    void retryHomeboundMap();
    renderListingsGrid(dormsData);
    renderAdminTables();
    if (window.Chart) initAnalyticsCharts();

    restoreActiveHold();
    holdStatusTimer = setInterval(refreshActiveHold, 15000);
    window.addEventListener('focus', refreshActiveHold);
    restoreDemoConversations();
    updateAIAssistant();
    refreshDashboardStats();
    const status = document.getElementById('connectionStatus');
    // Poll token-scoped student messages because anonymous clients cannot subscribe
    // directly to private chat tables. Also checks conversations after page reload.
    dormsData.forEach(d => d.rooms.forEach(syncBedCountStatus));
    pollStudentInbox();
    initializeHomeboundExtras();
    studentInboxTimer = setInterval(pollStudentInbox, 12000);
    window.addEventListener('focus', pollStudentInbox);
    window.addEventListener('focus', () => {
        if (currentPortal === 'owner') void loadOwnerInbox();
    });
    if (!HomeboundStore.configured) {
        status.textContent = 'Local preview';
        return;
    }

    // Do not show fabricated "live" listings while network data is loading.
    dormsData = [];
    refreshListingViews();
    status.textContent = 'Connecting to Supabase…';
    await loadListings();
    try {
        activeOwner = await HomeboundStore.currentOwner();
        if (activeOwner) await loadOwnerData();
        HomeboundStore.subscribe(kind => {
            if (kind === 'listings') loadListings();
            else if (kind === 'messages') { if (currentPortal === 'owner') loadOwnerInbox(); refreshStudentChat(); }
            else if (kind === 'holds') { if (currentPortal === 'owner') {loadOwnerHolds();void loadOwnerInbox();} refreshActiveHold(); }
            else if (kind === 'tenancies' || kind === 'payments') { if (activeOwner) loadOwnerRentData(); }
            else if (kind === 'announcements' && activeOwner) loadTenantAnnouncements();
            else if (kind === 'advance_reservations' && activeOwner) {loadAdvanceReservations();if(currentPortal==='owner')void loadOwnerInbox();}
        });
    } catch (err) {
        showToast(`Supabase authorization error: ${err.message}`, 'error');
    }
};

// Make Leaflet resilient to a blocked CDN; JS and CSS are both necessary.
let homeboundMapRetry = null;
let homeboundMapTileLayer = null;
const HOMEBOUND_MAP_CENTER = [16.4023, 120.5960];
// Standard OpenStreetMap street tiles. The website MUST send its origin as a
// Referer for this public service; index.html uses strict-origin-when-cross-origin.
// Follow https://operations.osmfoundation.org/policies/tiles/ for fair use.
// Do not cycle through alternate public servers to evade an access denial.
const HOMEBOUND_TILE_SOURCES = [
    {
        url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        options: {
            attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
            maxZoom: 19,
            // No subdomains, query-string cache busting, proxying or referer masking.
            referrerPolicy: 'strict-origin-when-cross-origin'
        }
    }
];
let homeboundTileSourceIndex = 0;

function loadMapAsset(url, type, timeoutMs = 4500) {
    return new Promise(resolve => {
        const asset = document.createElement(type === 'style' ? 'link' : 'script');
        let done = false;
        const finish = ok => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (!ok) asset.remove();
            resolve(ok);
        };
        if (type === 'style') { asset.rel = 'stylesheet'; asset.href = url; }
        else { asset.src = url; asset.async = true; }
        asset.onload = () => finish(true);
        asset.onerror = () => finish(false);
        const timer = setTimeout(() => finish(false), timeoutMs);
        document.head.appendChild(asset);
    });
}
async function loadHomeboundMapLibrary() {
    if (!window.L?.map) {
        const urls = [
            'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
            'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.js',
            'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js'
        ];
        for (const url of urls) {
            if (window.L?.map) break;
            await loadMapAsset(url, 'script');
        }
    }
    if (!window.L?.map) return false;
    // The original stylesheet is in index.html, but may be blocked independently.
    if (!document.querySelector('link[data-homebound-leaflet-style]')) {
        for (const url of [
            'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
            'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.css',
            'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css'
        ]) {
            if (await loadMapAsset(url, 'style')) {
                // Identify the successfully loaded backup for future retries.
                const links = [...document.querySelectorAll('link[rel="stylesheet"]')];
                const link = links.find(l => l.href === url);
                link?.setAttribute('data-homebound-leaflet-style', 'true');
                break;
            }
        }
    }
    return true;
}
function homeboundMapStatus(message='') {
    const el=document.getElementById('mapStatus');
    const msg=document.getElementById('mapStatusText');
    if (!el || !msg) return;
    msg.textContent=message;
    el.classList.toggle('hidden',!message);
}
async function retryHomeboundMap() {
    if (homeboundMapRetry) return homeboundMapRetry;
    homeboundMapStatus('Loading map of Baguio…');
    homeboundMapRetry = (async () => {
        try {
            const loaded = await loadHomeboundMapLibrary();
            if (!loaded) throw new Error('Could not load the map library. Check your internet connection, then try Retry map.');
            if (!leafletMap) initLeafletMap();
            else {
                leafletMap.invalidateSize();
                updateMapMarkers(dormsData);
                // Refresh the standard street-map tiles if retry is requested.
                if (homeboundMapTileLayer) chooseHomeboundTiles(leafletMap, homeboundTileSourceIndex);
            }
            setTimeout(() => leafletMap?.invalidateSize(), 250);
        } catch (err) {
            homeboundMapStatus(err?.message || 'Map is temporarily unavailable.');
        } finally {
            homeboundMapRetry = null;
        }
    })();
    return homeboundMapRetry;
}
function chooseHomeboundTiles(map, sourceIndex = 0) {
    if (!map || !window.L?.tileLayer) return;

    // Keep different tile layers for the student map and owner's location picker.
    // Removing the old layer prevents a previous 403 image from remaining visible.
    if (map._homeboundBaseTiles) {
        map.off('unload', map._homeboundBaseCleanup);
        map.removeLayer(map._homeboundBaseTiles);
    }
    const source = HOMEBOUND_TILE_SOURCES[sourceIndex];
    if (!source) return;
    const layer = L.tileLayer(source.url, {
        ...source.options,
        // Avoid requesting an unnecessary crossOrigin image mode.
        updateWhenIdle: true,
        keepBuffer: 2
    });
    map._homeboundBaseTiles = layer;
    if (map === leafletMap) homeboundMapTileLayer = layer;

    let errors = 0;
    let finished = false;
    const isCurrent = () => map._homeboundBaseTiles === layer && map.hasLayer(layer);
    const timeout = setTimeout(() => {
        if (!finished && isCurrent()) failed();
    }, 9000);
    function failed() {
        if (finished || !isCurrent()) return;
        finished = true;
        clearTimeout(timeout);
        if (sourceIndex + 1 < HOMEBOUND_TILE_SOURCES.length) {
            homeboundMapStatus('Trying another map provider…');
            map.removeLayer(layer);
            chooseHomeboundTiles(map, sourceIndex + 1);
        } else if (map === leafletMap) {
            homeboundMapStatus('Street map tiles could not load. Check browser Network for 403 errors and verify the site sends its Referer. Your property pins are still saved.');
        } else {
            const status = document.getElementById('listingPinStatus');
            if (status) status.textContent = 'Map background unavailable. Try reopening the listing editor.';
        }
    }
    layer.on('tileerror', () => { if (++errors >= 3) failed(); });
    layer.on('load', () => {
        if (finished || !isCurrent()) return;
        finished = true;
        clearTimeout(timeout);
        if (map === leafletMap) homeboundMapStatus('');
    });
    layer.addTo(map);
}
async function loadHomeboundChartLibrary() {
    if(window.Chart)return true;
    const urls=[
      'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.7/chart.umd.min.js',
      'https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js'
    ];
    for(const url of urls){
      if(window.Chart)return true;
      const success=await new Promise(resolve=>{
        const script=document.createElement('script');script.src=url;
        script.onload=()=>resolve(Boolean(window.Chart));script.onerror=()=>resolve(false);
        document.head.appendChild(script);
      });
      if(success)return true;
    }
    return Boolean(window.Chart);
}
function initLeafletMap() {
    if (leafletMap) return;
    const node = document.getElementById('map');
    if (!node || !window.L?.map) throw new Error('Map container or Leaflet library is missing.');
    leafletMap = L.map(node, {scrollWheelZoom:false}).setView(HOMEBOUND_MAP_CENTER,13);
    chooseHomeboundTiles(leafletMap, homeboundTileSourceIndex);
    updateMapMarkers(dormsData);
    setTimeout(() => leafletMap?.invalidateSize(), 200);
}
function updateMapMarkers(items) {
    if (!leafletMap) return;
    mapMarkers.forEach(marker => leafletMap.removeLayer(marker));
    mapMarkers=[];
    items.forEach(item => {
        const lat=item.lat==null?NaN:Number(item.lat),lng=item.lng==null?NaN:Number(item.lng);
        if(!Number.isFinite(lat)||!Number.isFinite(lng)||lat < -90||lat>90||lng < -180||lng>180)return;
        const marker=L.marker([lat,lng],{title:item.title,alt:`View ${item.title}`}).addTo(leafletMap);
        marker.bindTooltip(escHtml(item.title),{direction:'top'});
        marker.on('click',()=>openBedspaceViewer(item.id));
        mapMarkers.push(marker);
    });
    const count=document.getElementById('mapPinCount');
    const baguioPins=items.filter(d=>d.lat!=null&&d.lng!=null&&
        Number.isFinite(Number(d.lat))&&Number.isFinite(Number(d.lng))&&
        Math.abs(Number(d.lat)-16.4023)<0.27&&Math.abs(Number(d.lng)-120.5960)<0.27).length;
    if(count)count.textContent=baguioPins?`${baguioPins} Baguio ${baguioPins===1?'pin':'pins'} · click to inspect`:
        'No Baguio pins yet — add a listing and pin its location in the owner editor.';
}

function initializeListingPinMap() {
    const container = document.getElementById('listingPinMap');
    if (!container) return;
    if (!window.L) {
        document.getElementById('listingPinStatus').textContent = 'Map unavailable. Check internet connection, close and reopen this form to retry.';
        loadHomeboundMapLibrary().then(loaded => { if (loaded && !document.getElementById('modalListingEditor').classList.contains('hidden')) initializeListingPinMap(); });
        return;
    }
    if (!listingPinMap) {
        listingPinMap = L.map(container).setView([16.4023, 120.5960], 13);
        chooseHomeboundTiles(listingPinMap);
        listingPinMap.on('click', e => setListingPin(e.latlng.lat,e.latlng.lng));
    }
    setTimeout(() => {
        listingPinMap.invalidateSize();
        if (listingDraftCoordinates) listingPinMap.setView([listingDraftCoordinates.lat,listingDraftCoordinates.lng],16);
        else listingPinMap.setView([16.4023,120.5960],13);
    }, 100);
}
function setListingPin(lat,lng) {
    lat=Number(lat);lng=Number(lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) return;
    listingDraftCoordinates={lat,lng};
    if (listingPinMap) {
        if (!listingPinMarker) {
            listingPinMarker=L.marker([lat,lng],{draggable:true,title:'Drag to refine property location'}).addTo(listingPinMap);
            listingPinMarker.on('dragend', () => {
                const point=listingPinMarker.getLatLng();
                setListingPin(point.lat,point.lng);
            });
        } else listingPinMarker.setLatLng([lat,lng]);
    }
    document.getElementById('listingPinStatus').textContent=`Pinned at ${lat.toFixed(6)}, ${lng.toFixed(6)} · drag marker to adjust`;
}
function clearListingPin() {
    listingDraftCoordinates=null;
    if (listingPinMap && listingPinMarker) listingPinMap.removeLayer(listingPinMarker);
    listingPinMarker=null;
    const label=document.getElementById('listingPinStatus');
    if (label) label.textContent='No location pinned yet. Click the map to add one.';
}

function switchPortal(targetPortal) {
    if (targetPortal !== 'owner' && hbTenantRentOpenId !== null) closeTenantRentDetails();
    if (targetPortal === 'owner') {
        if ((HomeboundStore.configured && !activeOwner) || (!HomeboundStore.configured && !demoOwnerAuthenticated)) {
            attemptOwnerLogin(); return;
        }
        document.getElementById('studentPortalView').classList.add('hidden');
        document.getElementById('ownerPortalView').classList.remove('hidden');
        document.getElementById('btnPortalStudent').className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-900 transition flex items-center space-x-1.5';
        document.getElementById('btnPortalOwner').className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white shadow-sm transition flex items-center space-x-1.5';
        currentPortal = 'owner';
        switchAdminTab('overview');
        closeHomeboundToolPanels();
        document.getElementById('studentToolAnnouncement')?.classList.add('hidden');
        closeLiveChat();
        renderAdminListings();
        loadOwnerData();
        refreshDashboardStats();
    } else {
        document.getElementById('ownerPortalView').classList.add('hidden');
        document.getElementById('studentPortalView').classList.remove('hidden');
        document.getElementById('btnPortalStudent').className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-white text-slate-900 shadow-sm transition flex items-center space-x-1.5';
        document.getElementById('btnPortalOwner').className = 'px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-500 hover:text-slate-900 transition flex items-center space-x-1.5';
        currentPortal = 'student';
        document.getElementById('studentToolAnnouncement')?.classList.remove('hidden');
        setTimeout(() => leafletMap?.invalidateSize(), 80);
    }
    updateAIAssistant();
    renderStudentInbox();
    refreshHoldBanner();
    if (targetPortal === 'student') {pollStudentInbox();refreshActiveHold();if (typeof loadPublicAnnouncements === 'function') void loadPublicAnnouncements();}
}

function attemptOwnerLogin() {
    if (currentPortal === 'owner') return;
    if ((HomeboundStore.configured && activeOwner) || (!HomeboundStore.configured && demoOwnerAuthenticated)) {
        switchPortal('owner');
        return;
    }
    const live = HomeboundStore.configured;
    document.getElementById('ownerEmailRow').classList.toggle('hidden', !live);
    document.getElementById('ownerEmail').required = live;
    document.getElementById('ownerPasswordLabel').textContent = live ? 'Account Password' : 'Demo Passcode';
    document.getElementById('ownerAuthHint').textContent = live
        ? 'Log in with a Supabase Auth account approved in the landlords table.'
        : 'Demo code: admin123 (not used in Supabase mode).';
    document.getElementById('adminPasscode').value = '';
    document.getElementById('modalOwnerAuth').classList.remove('hidden');
}

async function verifyOwnerPasscode(event) {
    if (event) event.preventDefault();
    const pass = document.getElementById('adminPasscode').value;
    const submit = document.getElementById('ownerLoginSubmit');
    if (!HomeboundStore.configured) {
        if (pass === 'admin123') {
            demoOwnerAuthenticated = true;
            closeModal('modalOwnerAuth');
            switchPortal('owner');
        } else {
            showToast('Invalid demo passcode.', 'error');
        }
        return;
    }
    const email = document.getElementById('ownerEmail').value.trim();
    if (!email || !pass) { showToast('Enter your landlord email and password.', 'error'); return; }
    submit.disabled = true;
    submit.textContent = 'Authenticating...';
    try {
        activeOwner = await HomeboundStore.login(email, pass);
        closeModal('modalOwnerAuth');
        switchPortal('owner');
    } catch (err) {
        showToast(`Landlord sign-in failed: ${err.message}`, 'error');
    } finally {
        submit.disabled = false;
        submit.textContent = 'Authenticate';
    }
}

async function logoutOwner() {
    if (HomeboundStore.configured) {
        try { await HomeboundStore.logout(); }
        catch (err) { showToast(`Sign-out failed: ${err.message}`, 'error'); return; }
        activeOwner = null;
    } else {
        demoOwnerAuthenticated = false;
    }
    switchPortal('student');
    showToast('Signed out of the landlord portal.', 'info');
}

function renderListingsGrid(items) {
    const container = document.getElementById('listingsGrid');
    document.getElementById('listingCount').innerText = items.length;

    if (items.length === 0) {
        container.innerHTML = `
            <div class="col-span-full text-center py-12 bg-white rounded-2xl border border-slate-200">
                <i class="fa-solid fa-house-circle-xmark text-4xl text-slate-300 mb-2"></i>
                <h3 class="font-bold text-slate-700">No properties found</h3>
                <p class="text-xs text-slate-400">Try relaxing your search location or price range filters.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = items.map(dorm => `
        <div class="bg-white rounded-2xl overflow-hidden border border-slate-200/80 shadow-sm hover:shadow-md transition group flex flex-col">
            <!-- Image Header -->
            <div class="relative h-48 overflow-hidden bg-slate-100">
                <img src="${safeImageUrl(dorm.mainImage)}" alt="${escHtml(dorm.title)}" class="w-full h-full object-cover group-hover:scale-105 transition duration-300">
                <div class="absolute top-3 left-3 flex flex-col items-start space-y-1">
                    <span class="inline-flex w-fit max-w-full self-start whitespace-nowrap bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-bold px-2.5 py-1 rounded-lg">
                        ${escHtml(dorm.type)}
                    </span>
                    <span class="inline-flex w-fit max-w-full self-start whitespace-nowrap ${dorm.rooms.some(r => isRoomAvailable(r.status)) ? 'bg-brand-600/90' : 'bg-rose-600/90'} text-white text-[10px] font-bold px-2.5 py-1 rounded-lg shadow-sm">
                        ${escHtml(dorm.rooms.some(r => isRoomAvailable(r.status)) ? 'Available' : 'Fully Occupied')}
                    </span>
                </div>
                <div class="absolute bottom-2 right-2 bg-slate-900/70 text-white text-[10px] px-2 py-0.5 rounded backdrop-blur-sm">
                    <i class="fa-solid fa-clock mr-1"></i>${escHtml(dorm.lastUpdated)}
                </div>
            </div>

            <!-- Card Body -->
            <div class="p-5 flex-1 flex flex-col justify-between space-y-4">
                <div class="space-y-2">
                    <div class="flex items-center text-xs text-brand-700 font-bold">
                        <i class="fa-solid fa-location-dot mr-1"></i> ${escHtml(dorm.locationZone)} • <span class="text-slate-500 font-normal ml-1">${escHtml(dorm.distance)}</span>
                    </div>
                    <h3 class="font-bold text-slate-900 text-base leading-snug hover:text-brand-600 cursor-pointer" onclick="openBedspaceViewer('${validListingId(dorm.id) ? dorm.id : ''}')">
                        ${escHtml(dorm.title)}
                    </h3>
                    
                    <div class="text-xs text-slate-500 line-clamp-1">
                        Owner: <strong class="text-slate-700">${escHtml(dorm.ownerName)}</strong>
                    </div>
                </div>

                <!-- Price & Action CTA -->
                <div class="pt-3 border-t border-slate-100 flex items-center justify-between">
                    <div>
                        <span class="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Price Range</span>
                        <span class="text-base font-extrabold text-slate-900">${escHtml(dorm.priceRangeStr)}</span>
                    </div>
                    <button onclick="openBedspaceViewer('${validListingId(dorm.id) ? dorm.id : ''}')" class="bg-brand-600 hover:bg-brand-700 text-white text-xs font-bold px-3.5 py-2 rounded-xl transition flex items-center shadow-md shadow-brand-600/20">
                        <span>Inspect Rooms</span>
                        <i class="fa-solid fa-arrow-right ml-1.5 text-[10px]"></i>
                    </button>
                </div>
            </div>
        </div>
    `).join('');
}

function applyFilters() {
    const query = document.getElementById('filterLocation').value.trim().toLocaleLowerCase();
    const priceRange = document.getElementById('filterPriceRange').value;
    const tokens = query.split(/\s+/).filter(Boolean);
    const selectedPoint = typeof hbStudentSearchPoint !== 'undefined' ? hbStudentSearchPoint : null;
    const filtered = dormsData.filter(d => {
        const searchable = `${d.locationZone || ''} ${d.distance || ''} ${d.title || ''}`.toLocaleLowerCase();
        const localPart=query.includes(', baguio city') ? query.split(',')[0].trim() : '';
        const textMatch=tokens.every(token=>searchable.includes(token)) || (localPart && searchable.includes(localPart));
        const hasPin=d.lat!=null && d.lng!=null && Number.isFinite(Number(d.lat)) && Number.isFinite(Number(d.lng));
        const nearby=selectedPoint && hasPin && hbStraightLineKm({lat:Number(d.lat),lng:Number(d.lng)},selectedPoint)<=3;
        if (!nearby && !textMatch) return false;
        if (priceRange !== 'ALL') {
            const [min,max] = priceRange.split('-').map(Number);
            if (d.maxPrice < min || d.minPrice > max) return false;
        }
        return true;
    });
    renderListingsGrid(filtered);
    updateMapMarkers(filtered);
}

function resetFilters() {
    document.getElementById('filterLocation').value = '';
    document.getElementById('filterPriceRange').value = 'ALL';
    if (typeof hbStudentSearchPoint !== 'undefined') hbStudentSearchPoint = null;
    document.getElementById('studentLocationSuggestions')?.classList.add('hidden');
    document.getElementById('studentSearchRadius')?.classList.add('hidden');
    applyFilters();
}

function openBedspaceViewer(dormId) {
    const dorm = dormsData.find(d => d.id === dormId);
    if (!dorm) return;

    activeDormViewing = dorm;
    selectedRoomIndex = 0;

    document.getElementById('modalDormTitle').innerText = dorm.title;
    document.getElementById('modalDormSub').innerText = dorm.locationZone;

    renderRoomDetails();
    renderRoomSelectorList();

    document.getElementById('modalBedspaceViewer').classList.remove('hidden');
    document.getElementById('modalBedspaceViewer').classList.toggle('chat-side-open', !document.getElementById('liveChatDrawer').classList.contains('hidden'));
}

function renderRoomDetails() {
    const room = activeDormViewing?.rooms[selectedRoomIndex];
    if (!room) return;
    document.getElementById('modalRoomName').innerText = room.name;
    document.getElementById('modalRoomPrice').innerText = `₱${Number(room.price).toLocaleString()} / mo`;
    document.getElementById('modalRoomCap').innerText = `${displayBedSlots(room).filter(b=>b.status==='Available').length} / ${displayBedSlots(room).length} beds available`;
    document.getElementById('modalRoomTypeTag').innerText = activeDormViewing.type;
    document.getElementById('modalRoomDesc').textContent = room.note ? `${room.note} • Status: ${room.status}` : `Room status: ${room.status}`;
    document.getElementById('modalPropertyNote').textContent = activeDormViewing.note || '';
    document.getElementById('modalOwnerName').textContent = activeDormViewing.ownerName || 'Property manager';
    const ownerPhoneLink = document.getElementById('modalOwnerPhone');
    const phone = String(activeDormViewing.ownerPhone || '').trim();
    ownerPhoneLink.textContent = phone || 'Contact owner through chat';
    ownerPhoneLink.href = /^\+?[0-9()\s-]{7,35}$/.test(phone) ? `tel:${phone.replace(/[^+\d]/g, '')}` : '#';
    showExpectedBedAvailability(room);
    updateRoomMoveInHint();
    document.getElementById('roomActiveImage').src = safeImageUrl(room.images[0]).replaceAll('&amp;', '&');
    const thumbsContainer = document.getElementById('roomThumbnails');
    thumbsContainer.innerHTML = room.images.map((img, idx) => `
        <img src="${safeImageUrl(img)}" alt="Room image ${idx + 1}" onclick="switchRoomImageByIndex(${idx})"
        class="w-16 h-12 rounded-lg object-cover cursor-pointer border-2 hover:border-brand-500 transition ${idx === 0 ? 'border-brand-600' : 'border-transparent'}">
    `).join('');
    const amContainer = document.getElementById('modalRoomAmenities');
    amContainer.innerHTML = room.amenities.map(am => `
        <span class="bg-slate-200 text-slate-800 text-[10px] font-semibold px-2 py-0.5 rounded-md"><i class="fa-solid fa-check text-brand-600 mr-1"></i>${escHtml(am)}</span>
    `).join('');
}

function switchRoomImageByIndex(index) {
    const image = activeDormViewing?.rooms[selectedRoomIndex]?.images[index];
    if (image) switchRoomImage(image);
}

function switchRoomImage(imgUrl) {
    document.getElementById('roomActiveImage').src = safeImageUrl(imgUrl).replaceAll('&amp;', '&');
}

function renderRoomSelectorList() {
    const container = document.getElementById('roomSelectorList');
    container.innerHTML = activeDormViewing.rooms.map((rm, idx) => `
        <div onclick="selectRoomIndex(${idx})" class="p-3 rounded-xl border cursor-pointer transition ${idx === selectedRoomIndex ? 'border-brand-600 bg-brand-50/50 shadow-sm' : 'border-slate-200 bg-white hover:border-slate-300'}">
            <div class="flex items-center justify-between font-bold text-slate-900 mb-1">
                <span class="text-xs">${escHtml(rm.name)}</span>
                <span class="text-brand-700 text-xs">₱${rm.price}</span>
            </div>
            <div class="text-[10px] text-slate-500 flex justify-between">
                <span>${escHtml(rm.capacity)}</span>
                <span class="font-semibold text-brand-600">${escHtml(rm.status)}</span>
            </div>
        </div>
    `).join('');
}

function selectRoomIndex(idx) {
    selectedRoomIndex = idx;
    renderRoomDetails();
    renderRoomSelectorList();
}

/* ==========================================================================
   24-HOUR HOLD & VISITATION WORKFLOW
   ========================================================================== */
function normalizeVisitTimeInput(input) {
    const raw=String(input.value || '').trim();
    let hour,minute;
    const withColon=raw.match(/^(\d{1,2}):(\d{2})$/);
    const digits=raw.match(/^(\d{3,4})$/);
    if (withColon) { hour=Number(withColon[1]);minute=Number(withColon[2]); }
    else if (digits) { hour=Number(raw.slice(0,-2));minute=Number(raw.slice(-2)); }
    else return false;
    if (!Number.isInteger(hour) || hour>23 || !Number.isInteger(minute) || minute>59) return false;
    input.value=`${String(hour).padStart(2,'0')}:${String(minute).padStart(2,'0')}`;
    return true;
}


function openPreHoldForm() {
    if (!isRoomAvailable(activeDormViewing?.rooms[selectedRoomIndex]?.status)) {
        showToast('This room is currently occupied or unavailable.', 'error'); return;
    }
    const date = document.getElementById('holdVisitDate');
    date.min = localDateISO(new Date());
    if (!date.value || date.value < date.min) date.value = date.min;
    document.getElementById('holdVisitTime').value = '10:00';
    renderHourlyVisitSlots();
    closeModal('modalBedspaceViewer');
    closeLiveChat();
    document.getElementById('modalPreHoldForm').classList.remove('hidden');
}

async function submitHoldRequest(e) {
    e.preventDefault();
    if (!activeDormViewing?.rooms[selectedRoomIndex]) return;
    const form = e.target;
    const button = form.querySelector('button[type="submit"]');
    const name = document.getElementById('holdStudentName').value.trim();
    const phone = document.getElementById('holdStudentPhone').value.trim();
    const email = document.getElementById('holdStudentEmail').value.trim();
    const visitDate = document.getElementById('holdVisitDate').value;
    const visitTimeInput = document.getElementById('holdVisitTime');
    if (!normalizeVisitTimeInput(visitTimeInput)) {
        showToast('Enter a valid visitation time (HH:MM, such as 09:30).', 'error'); return;
    }
    const visitTime = visitTimeInput.value;
    if (typeof hbVisitSlotRefreshing !== 'undefined' && (hbVisitSlotRefreshing || !visitTime)) {
        showToast('Choose an available visitation hour after the schedule loads.', 'error');
        return;
    }
    // Server-side validation also prevents a race when another owner action confirms this hour.
    if (typeof hbBookedVisitSlots !== 'undefined' && hbBookedVisitSlots.has(visitTime)) {
        showToast('This visitation hour has already been booked. Choose another available time.', 'error');
        await refreshVisitSlotAvailability();
        return;
    }
    if (!name || !phone || !email || !visitDate || visitDate < localDateISO(new Date())) {
        showToast('Please complete the visitation form with today or a future date.', 'error'); return;
    }
    if (visitTime < '08:00' || visitTime > '19:00' || !visitTime.endsWith(':00')) {
        showToast('Choose a one-hour window starting at 08:00 through 19:00.', 'error'); return;
    }
    const room = activeDormViewing.rooms[selectedRoomIndex];
    const token = crypto.randomUUID();
    let previousChat = {};
    try { previousChat = JSON.parse(localStorage.getItem(`homebound-chat-${activeDormViewing.id}`) || '{}') || {}; }
    catch (_) { previousChat = {}; }
    const payload = { dormId: activeDormViewing.id, dormTitle: activeDormViewing.title,
        roomName: room.name, studentName: name, phone, email, visitDate, visitTime,
        token, chatToken: previousChat.token || crypto.randomUUID(),
        conversationId: previousChat.id || null,
        timestamp: new Date().toISOString(), status: 'Pending Approval' };
    button.disabled = true;
    button.textContent = 'Submitting…';
    try {
        if (HomeboundStore.configured) {
            const result = await HomeboundStore.createHold(payload);
            payload.id = result.id;
            payload.conversationId = result.conversationId;
        } else {
            payload.id = crypto.randomUUID();
            let conv = demoConversations.find(c => c.id === payload.conversationId);
            if (!conv) {
                payload.conversationId = crypto.randomUUID();
                conv = { id:payload.conversationId, listingId:payload.dormId,
                    updatedAt:new Date().toISOString(), messages:[] };
                demoConversations.unshift(conv);
                saveDemoConversations();
            }
            visitationsList.unshift({ id: payload.id, ...payload, studentPhone: phone,
                studentEmail: email, visitSlot: formatVisitTime(visitTime), status: 'Pending Approval' });
        }
        studentHolds.unshift(payload);
        activeUserHold = payload;
        // New requests are always shown, even if previous status alerts were dismissed.
        saveStudentHolds();
        localStorage.setItem('homebound-chat-'+payload.dormId, JSON.stringify({
            id:payload.conversationId, token:payload.chatToken,
            seenOwnerIds:previousChat.seenOwnerIds || []
        }));
        pollStudentInbox();
        refreshHoldBanner();
        if (currentPortal === 'owner') await loadOwnerData();
        else renderAdminTables();
        closeModal('modalPreHoldForm');
        document.getElementById('modalHoldConfirmation').classList.remove('hidden');
        showToast('Your hold request has been submitted.', 'success');
    } catch (err) {
        showToast(`Unable to submit hold request: ${err.message}`, 'error');
        if (typeof refreshVisitSlotAvailability === 'function') void refreshVisitSlotAvailability();
    } finally {
        button.disabled = false;
        button.textContent = 'Submit Hold Request';
    }
}

async function openHoldStatusModal(holdId = null) {
    if (!studentHolds.length) { showToast('You have no hold requests yet.', 'info'); return; }
    if (holdId) activeUserHold=studentHolds.find(h=>h.id===holdId) || activeUserHold;
    else activeUserHold=studentHolds.find(h=>h.id===activeUserHold?.id) || studentHolds[0];
    await refreshActiveHold();
    renderStudentHoldList();
    document.getElementById('modalHoldConfirmation').classList.remove('hidden');
}
function selectStudentHold(id) {
    activeUserHold=studentHolds.find(h=>h.id===id) || activeUserHold;
    renderStudentHoldList();
}
async function revokeActiveHold() {
    const hold=activeUserHold;
    if (!hold || !['Pending Approval','Confirmed Visit'].includes(hold.status)) return;
    try {
        if (HomeboundStore.configured) {
            const updated = await HomeboundStore.cancelHold(hold.id, hold.token);
            if (!updated) throw new Error('This request is no longer cancellable. Refresh its status.');
        } else {
            const found = visitationsList.find(v => v.id === hold.id);
            if (found) found.status = 'Cancelled by Student';
        }
        hold.status='Cancelled by Student';
        hold.statusUpdatedAt=new Date().toISOString();
        saveStudentHolds();
        refreshHoldBanner();
        renderStudentHoldList();
        if (currentPortal === 'owner') await loadOwnerData();
        renderAdminTables();
        showToast('Selected hold request cancelled.', 'success');
    } catch (err) { showToast(`Could not cancel request: ${err.message}`, 'error'); }
}

/* ==========================================================================
   INTEGRATED LIVE CHAT & AI FLOATING ASSISTANT
   ========================================================================== */

function openChatFromModal() {
    if (!activeDormViewing) return;
    // Keep the room preview open, so a student can refer to room details while chatting.
    openLiveChat(activeDormViewing.ownerName);
    document.getElementById('modalBedspaceViewer').classList.add('chat-side-open');
}

async function openLiveChat(ownerName) {
    const dorm = activeDormViewing;
    if (!dorm) { showToast('Select a property before messaging its owner.', 'info'); return; }
    studentChatListingId = dorm.id;
    document.getElementById('chatOwnerTitle').textContent = ownerName || dorm.ownerName || 'Property Owner';
    document.getElementById('chatOwnerAvatar').textContent = (ownerName || dorm.ownerName || 'O')[0];
    closeHomeboundToolPanels();
    document.getElementById('liveChatDrawer').classList.remove('hidden');
    document.getElementById('modalBedspaceViewer').classList.add('chat-side-open');
    let saved;
    try { saved = JSON.parse(localStorage.getItem(`homebound-chat-${dorm.id}`) || 'null'); }
    catch (_) { saved = null; }
    studentChatToken = saved?.token || crypto.randomUUID();
    studentConversationId = saved?.id || null;
    if (!HomeboundStore.configured) {
        const current = demoConversations.find(c => c.id === studentConversationId);
        if (!current) studentConversationId = null;
    }
    await refreshStudentChat();
    clearInterval(liveChatRefreshTimer);
    if (HomeboundStore.configured) liveChatRefreshTimer = setInterval(refreshStudentChat, 7000);
}

function closeLiveChat() {
    document.getElementById('liveChatDrawer').classList.add('hidden');
    document.getElementById('modalBedspaceViewer').classList.remove('chat-side-open');
    clearInterval(liveChatRefreshTimer);
    liveChatRefreshTimer = null;
}

async function sendLiveChatMessage(messageOverride) {
    const input = document.getElementById('liveChatInput');
    const msg = typeof messageOverride === 'string' ? messageOverride.trim() : input.value.trim();
    if (!msg || !studentChatListingId) return;
    if (msg.length > 2000) { showToast('Keep your message under 2000 characters.', 'error'); return; }
    input.disabled = true;
    try {
        if (HomeboundStore.configured) {
            studentConversationId = await HomeboundStore.studentSend(
                studentChatListingId, studentConversationId, studentChatToken, msg);
        } else {
            let conversation = demoConversations.find(c => c.id === studentConversationId);
            if (!conversation) {
                studentConversationId = crypto.randomUUID();
                conversation = { id: studentConversationId, listingId: studentChatListingId,
                    updatedAt: new Date().toISOString(), messages: [] };
                demoConversations.unshift(conversation);
            }
            conversation.messages.push({ id: crypto.randomUUID(), sender: 'student', body: msg,
                created_at: new Date().toISOString() });
            conversation.updatedAt = new Date().toISOString();
            saveDemoConversations();
        }
        const chatKey = `homebound-chat-${studentChatListingId}`;
        let oldChat = {};
        try { oldChat = JSON.parse(localStorage.getItem(chatKey) || '{}') || {}; } catch (_) {}
        localStorage.setItem(chatKey, JSON.stringify({ id:studentConversationId,
            token:studentChatToken, seenOwnerIds:oldChat.seenOwnerIds || [] }));
        pollStudentInbox();
        input.value = '';
        await refreshStudentChat();
        if (currentPortal === 'owner') await loadOwnerInbox();
    } catch (err) { showToast(`Message not sent: ${err.message}`, 'error'); }
    finally { input.disabled = false; input.focus(); }
}

function sendQuickMessage(txt) { sendLiveChatMessage(txt); }

// Image links travel inside the existing chat body; the student RPC already returns body.
// Uploaded images use the existing public listing-images bucket (do not attach private documents).
const HB_CHAT_IMAGE_RE = /\n?\[HB_IMAGE:([^\]\r\n]+)\]$/;
function renderHomeboundChatBody(value) {
    const message = String(value || '');
    const match = message.match(HB_CHAT_IMAGE_RE);
    if (!match) return `<span class="whitespace-pre-wrap">${escHtml(message)}</span>`;
    const caption = message.slice(0, match.index).trim();
    // safeImageUrl strictly allows images over HTTPS or browser-managed local previews.
    const imageSrc = safeImageUrl(match[1]).replaceAll('&amp;', '&');
    if (imageSrc === FALLBACK_IMAGE) return `<span class="whitespace-pre-wrap">${escHtml(message)}</span>`;
    return `${caption ? `<p class="whitespace-pre-wrap mb-2">${escHtml(caption)}</p>` : ''}<a href="${escHtml(imageSrc)}" target="_blank" rel="noopener noreferrer" title="Open attached image"><img src="${escHtml(imageSrc)}" loading="lazy" alt="Photo shared by property owner" class="block max-w-full max-h-56 rounded-lg border border-slate-200 object-contain bg-white"></a>`;
}
function appendChatMessage(txt, sender, targetId = 'liveChatMessages', createdAt = null) {
    const box = document.getElementById(targetId);
    if (!box) return;
    const mine = targetId === 'ownerChatMessages' ? sender === 'owner' : sender === 'student';
    box.insertAdjacentHTML('beforeend', `<div class="flex ${mine ? 'justify-end' : 'justify-start'}">
      <div class="${mine ? 'bg-brand-600 text-white' : 'bg-white text-slate-800 border border-slate-200'} p-2.5 rounded-2xl max-w-[85%] shadow-sm break-words text-xs">
        ${renderHomeboundChatBody(txt)}
        ${hbTimeElement(createdAt, `block mt-1.5 text-[10px] text-right ${mine ? 'text-white/80' : 'text-slate-400'}`)}
      </div></div>`);
    box.scrollTop = box.scrollHeight;
}

function toggleAIChat() {
    const win=document.getElementById('aiAssistantWindow');
    const opening=win.classList.contains('hidden');
    closeHomeboundToolPanels();
    if (opening) {
        // Start with the preset prompts every time, for either portal.
        updateAIAssistant(true);
        win.classList.remove('hidden');
        if (window.innerWidth < 960) closeLiveChat();
    }
    syncHomeboundToolButtons();
}

function sendAIPrompt(promptText) {
    appendAIMessage(promptText, 'user');
    processAIResponse(promptText);
}

function sendCustomAIPrompt() {
    const input = document.getElementById('aiInput');
    const text = input.value.trim();
    if (!text) return;
    appendAIMessage(text, 'user');
    input.value = '';
    processAIResponse(text);
}

// AI conversations are intentionally temporary. Only the human-to-human
// messages above are retained; AI prompts start fresh on every opening.
function appendAIMessage(txt, sender, sentAt = new Date().toISOString(), portal = currentPortal) {
    if (portal !== currentPortal) return;
    const body = document.getElementById('aiChatBody');
    if (!body) return;
    const isUser = sender === 'user';
    const message = isUser
        ? `<span class="whitespace-pre-wrap">${escHtml(txt)}</span>`
        : String(txt);
    if (isUser) {
        body.insertAdjacentHTML('beforeend', `<div class="flex justify-end"><div class="bg-brand-600 text-white p-2.5 rounded-2xl rounded-tr-none max-w-[85%] shadow-sm break-words">
          ${message}${hbTimeElement(sentAt,'block mt-1.5 text-[10px] text-white/80 text-right')}
        </div></div>`);
    } else {
        body.insertAdjacentHTML('beforeend', `<div class="flex items-start space-x-2">
          <div class="w-6 h-6 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center font-bold text-[10px] shrink-0">AI</div>
          <div class="bg-white p-3 rounded-2xl rounded-tl-none border border-slate-200 shadow-sm text-slate-700 space-y-2 max-w-[85%] break-words">
            ${message}${hbTimeElement(sentAt,'block mt-1.5 text-[10px] text-slate-400 text-right')}
          </div></div>`);
    }
    body.scrollTop = body.scrollHeight;
}

function processAIResponse(query) {
    const requestPortal = currentPortal;
    const requestVersion = aiChatRenderVersion;
    setTimeout(() => {
        // Do not insert an old reply into a freshly reopened chat.
        if (requestPortal !== currentPortal || requestVersion !== aiChatRenderVersion ||
            document.getElementById('aiAssistantWindow')?.classList.contains('hidden')) return;
        if (requestPortal === 'owner') {
            const mine = getOwnerListings();
            const rooms = mine.flatMap(d => d.rooms);
            const available = rooms.filter(r => isRoomAvailable(r.status));
            const pending = getOwnerHoldList().filter(h => h.status === 'Pending Approval');
            const waiting = ownerConversations.length;
            const q = query.toLowerCase();
            const actions = [];
            if (/visit|hold|request|approve/.test(q)) actions.push(`${pending.length} hold request(s) are awaiting review. Confirm or decline them in the Visitations tab.`);
            if (/message|chat|inquir|response/.test(q)) actions.push(`You have ${waiting} student conversation(s) listed in the Messages tab. Answer recent inquiries promptly.`);
            if (/pric|rent|revenue|budget/.test(q)) {
                const prices = rooms.map(r => Number(r.price)).filter(Number.isFinite);
                if (prices.length) actions.push(`Your average listed room rate is ₱${Math.round(prices.reduce((a,b)=>a+b,0)/prices.length).toLocaleString()}. Compare rates and amenities before changing prices.`);
            }
            if (/occup|vacan|avail|listing|room/.test(q)) actions.push(`${available.length} of ${rooms.length} rooms are marked available. Check statuses regularly and add clear photos for vacant rooms.`);
            if (!actions.length) actions.push(`You manage ${mine.length} listings. Review availability, respond to ${waiting} conversations, and check the Analytics tab for property-specific recommendations.`);
            appendAIMessage(`<strong class="block mb-1">Landlord management suggestions</strong><p>${escHtml(actions.join(' '))}</p>`, 'ai', new Date().toISOString(), requestPortal);
            return;
        }
        const q = query.toLowerCase();
        const budget = q.match(/(?:₱|php\s*)?(\d{1,3}(?:,\d{3})+|\d{3,6})/i);
        const maxBudget = budget ? Number(budget[1].replaceAll(',','')) : null;
        let matching = dormsData.filter(d => d.rooms.some(r => isRoomAvailable(r.status)));
        if (maxBudget && /under|below|budget|up to|max|less/.test(q))
            matching = matching.filter(d => d.minPrice <= maxBudget);
        if (/aircon|wifi|wi-fi|study|bathroom|laundry/.test(q)) {
            const terms = q.match(/aircon|wifi|wi-fi|study|bathroom|laundry/g) || [];
            matching = matching.filter(d => d.rooms.some(r => terms.every(t => (r.amenities || []).some(a => a.toLowerCase().replace(/[- ]/g,'').includes(t.replace(/[- ]/g,''))))));
        }
        const locationQuery = q.match(/(?:near|in|around|at)\s+([\w\s-]{2,50})/);
        if (locationQuery) {
            const loc = locationQuery[1].replace(/\b(with|under|below|for)\b.*$/,'').trim();
            const zoned = matching.filter(d => `${d.locationZone} ${d.distance}`.toLowerCase().includes(loc));
            if (zoned.length) matching = zoned;
        }
        matching.sort((a,b) => a.minPrice-b.minPrice);
        if (!matching.length) { appendAIMessage('<p>No currently available listings match those criteria. Try another budget or location.</p>', 'ai', new Date().toISOString(), requestPortal); return; }
        const options = matching.slice(0,3).map(d => `<div class="p-2 border border-slate-200 rounded-lg bg-white">
          <strong class="block">${escHtml(d.title)}</strong><span class="block text-brand-700 font-semibold">${escHtml(d.priceRangeStr)}</span>
          <span class="block text-slate-500">${escHtml(d.locationZone)}</span>
          <button onclick="openBedspaceViewer('${validListingId(d.id) ? d.id : ''}')" class="mt-1 text-brand-700 font-bold underline">Inspect rooms</button></div>`).join('');
        appendAIMessage(`<p class="mb-2">Here are ${matching.length > 3 ? 'three of the' : ''} matching available properties:</p>${options}`, 'ai', new Date().toISOString(), requestPortal);
    }, 350);
}

/* ==========================================================================
   ADMIN / OWNER DASHBOARD MANAGEMENT & SMS PAYMENT TRACKER
   ========================================================================== */

/* ===========================================================================
   TENANT ASSIGNMENTS & MONTHLY RENT SCHEDULES
   Owner alone confirms a rental; student hold requests do not create tenants.
   The backend uses an atomic RPC to prevent room/bedspace overbooking.
   =========================================================================== */
function formatPeso(amount) {
    return `₱${Number(amount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
function currentPhilippineDate() {
    const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(p => [p.type, p.value]));
    return `${values.year}-${values.month}-${values.day}`;
}
function rentalRoomCapacity(room) {
    return displayBedSlots(room).length;
}
function activeTenantCount(listingId, roomName) {
    return tenantRecords.filter(t => t.status === 'Active' &&
        t.listing_id === listingId && t.room_name === roomName).length;
}
function availableRentalSlots(listingId,room) {
    return displayBedSlots(room).filter(b => b.status==='Available').length;
}
function assignedRentStatus(record) {
    return record.paid_at ? 'Paid' : String(record.due_date) < currentPhilippineDate() ? 'Overdue' : 'Pending';
}
function getPaymentViewRecords() {
    return rentRecords.map(payment => {
        const tenant = tenantRecords.find(t => t.id === payment.tenancy_id);
        if (!tenant) return null;
        return {
            id: payment.id, tenantId: tenant.id, tenantName: tenant.tenant_name,
            phone: tenant.tenant_phone, email: tenant.tenant_email,
            unitName: `${lookupPropertyName(tenant.listing_id)} — ${tenant.room_name}`,
            amount: Number(payment.amount_due), dueDate: payment.due_date,
            status: assignedRentStatus(payment), paidAt: payment.paid_at
        };
    }).filter(Boolean).sort((a,b) => b.dueDate.localeCompare(a.dueDate));
}
// The landlord's Tenants & Rent details open in their own popup (as in My Properties).
// Keep the tenant card grid stationary, retain all original rent/payment handlers,
// and preserve the selected tenant through live payment updates.
let hbTenantRentOpenId = null;
let hbTenantRentPreviousFocus = null;
let hbTenantRentPreviousOverflow = '';
// Editing is kept within the existing tenant details modal; never replace a tenant
// or its QR token to edit contact details or rent terms.
let hbTenantEditingId = null;

let hbTenantArchiveView = false;
const HB_DEMO_TENANT_ARCHIVE_KEY = 'homebound-demo-archived-tenant-ids-v1';
let hbDemoTenantArchiveIds = new Set();
try {
    const savedIds = JSON.parse(localStorage.getItem(HB_DEMO_TENANT_ARCHIVE_KEY) || '[]');
    if (Array.isArray(savedIds)) hbDemoTenantArchiveIds = new Set(savedIds.filter(id => typeof id === 'string'));
} catch (error) {
    console.warn('Could not restore local tenant archive preferences:', error);
}
// Ending a tenancy ALWAYS moves it to Archive, including previously ended records.
// Manually archiving an active tenancy hides it from current cards but DOES NOT
// end it or suspend rent generation, and never changes its QR access token.
function hbTenantIsArchived(tenant) {
    return tenant.status === 'Ended' || Boolean(tenant.archived_at) ||
        (!HomeboundStore.configured && hbDemoTenantArchiveIds.has(String(tenant.id)));
}
function toggleTenantArchiveView() {
    hbTenantArchiveView = !hbTenantArchiveView;
    // Start each view with a clear search; archived records never use a payment filter.
    const search = document.getElementById('hbTenantSearch');
    if (search) search.value = '';
    const payment = document.getElementById('paymentStatusFilter');
    if (payment) payment.value = 'all';
    renderAdminTables();
}
async function setTenantArchived(tenancyId, archive) {
    const tenant = tenantRecords.find(t => String(t.id) === String(tenancyId));
    if (!tenant) return;
    if (tenant.status === 'Ended' && !archive) {
        showToast('Ended tenancies remain in Archive to preserve the rental history.', 'error');
        return;
    }
    if (archive) {
        const accepted = await homeboundConfirm({
            title: 'Archive this tenant?',
            message: `Move ${tenant.tenant_name || 'this tenant'} to Archive? Their tenancy and payment records will not be deleted. If active, rent tracking and occupancy will continue until you end the tenancy.`,
            confirmLabel: 'Archive tenant', tone: 'warning'
        });
        if (!accepted) return;
    }
    try {
        if (HomeboundStore.configured) {
            const { data, error } = await HomeboundStore.getClient().rpc('homebound_set_tenancy_archived', {
                p_tenancy_id: tenant.id, p_archived: Boolean(archive)
            });
            if (error) throw error;
            if (!data) throw new Error('The tenancy could not be updated.');
            // Keep the new state visible even while another live refresh is underway.
            tenant.archived_at = archive ? (tenant.archived_at || new Date().toISOString()) : null;
            await loadOwnerRentData();
        } else {
            if (archive) hbDemoTenantArchiveIds.add(String(tenant.id));
            else hbDemoTenantArchiveIds.delete(String(tenant.id));
            localStorage.setItem(HB_DEMO_TENANT_ARCHIVE_KEY, JSON.stringify([...hbDemoTenantArchiveIds]));
            tenant.archived_at = archive ? new Date().toISOString() : null;
        }
        if (hbTenantRentOpenId === String(tenancyId)) closeTenantRentDetails();
        renderAdminTables();
        showToast(archive ? 'Tenant moved to Archive.' : 'Tenant restored to current records.', 'success');
    } catch (error) {
        showToast(`Unable to ${archive ? 'archive' : 'restore'} tenant: ${error.message}`, 'error');
    }
}

function openTenantEdit(tenancyId) {
    const tenant = tenantRecords.find(t => String(t.id) === String(tenancyId));
    if (!tenant || tenant.status !== 'Active' || hbTenantRentOpenId !== String(tenancyId)) return;
    hbTenantEditingId = String(tenancyId);
    const info = document.querySelector('#hbTenantRentDetails details[data-hb-tenant-section="info"]');
    if (info) info.open = true;
    renderRentTracker();
    document.getElementById('hbTenantEditName')?.focus({preventScroll: true});
}
function cancelTenantEdit() {
    hbTenantEditingId = null;
    renderRentTracker();
    document.querySelector('#hbTenantRentDetails details[data-hb-tenant-section="info"]')?.setAttribute('open', '');
}
function hbTenantEditValue(form, field) {
    return String(form.elements.namedItem(field)?.value ?? '').trim();
}
async function submitTenantEdit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.reportValidity()) return;
    const tenant = tenantRecords.find(t => String(t.id) === hbTenantEditingId);
    if (!tenant || tenant.status !== 'Active' || String(tenant.id) !== hbTenantRentOpenId) {
        showToast('An active tenancy must be selected before editing.', 'error');return;
    }
    const payload = {
        name: hbTenantEditValue(form, 'tenantName'),
        phone: hbTenantEditValue(form, 'tenantPhone'),
        email: hbTenantEditValue(form, 'tenantEmail'),
        monthlyRent: Number(hbTenantEditValue(form, 'monthlyRent')),
        dueDay: Number(hbTenantEditValue(form, 'dueDay')),
        plannedEnd: hbTenantEditValue(form, 'plannedEnd') || null
    };
    const validDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
    if (payload.name.length < 2 || payload.name.length > 150 ||
        payload.phone.length < 7 || payload.phone.length > 35 ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email) || payload.email.length > 250 ||
        !Number.isFinite(payload.monthlyRent) || payload.monthlyRent <= 0 || payload.monthlyRent > 10000000 ||
        !Number.isInteger(payload.dueDay) || payload.dueDay < 1 || payload.dueDay > 31 ||
        (payload.plannedEnd && (!validDate(payload.plannedEnd) ||
           payload.plannedEnd < currentPhilippineDate() || payload.plannedEnd < tenant.start_date))) {
        showToast('Check the required contact, rent, due-day, and expected move-out fields.', 'error');return;
    }
    const termsChanged = Number(tenant.monthly_rent) !== payload.monthlyRent ||
        Number(tenant.due_day) !== payload.dueDay;
    if (termsChanged && !await homeboundConfirm({
        title:'Update tenancy rent terms?',
        message:'The new monthly rent and due day will apply to unpaid installments from next month onward. Paid and past payment records will remain unchanged.',
        confirmLabel:'Save rent terms',tone:'warning'
    })) return;

    const save = form.querySelector('[type="submit"]');
    save.disabled = true;
    try {
        if (HomeboundStore.configured) {
            const {data,error} = await HomeboundStore.getClient().rpc('homebound_edit_tenancy', {
                p_tenancy_id: tenant.id, p_tenant_name:payload.name,
                p_tenant_phone:payload.phone, p_tenant_email:payload.email,
                p_monthly_rent:payload.monthlyRent, p_due_day:payload.dueDay,
                p_planned_end_date:payload.plannedEnd
            });
            if (error) throw error;
            if (!data) throw new Error('Tenancy record could not be updated.');
        } else {
            const previousExpected = tenant.planned_end_date || null;
            if (previousExpected !== payload.plannedEnd) {
                const future = typeof hbDemoAdvance !== 'undefined' ? hbDemoAdvance : [];
                if (future.some(r => String(r.listingId || r.listing_id) === String(tenant.listing_id) &&
                    (r.roomName || r.room_name) === tenant.room_name &&
                    (r.bedSlot || r.bed_slot) === tenant.bed_slot && r.status === 'Approved' &&
                    (!payload.plannedEnd || payload.plannedEnd >= (r.moveIn || r.move_in_date)))) {
                    throw new Error('The expected move-out conflicts with an approved reservation.');
                }
                const room = dormsData.find(d => String(d.id) === String(tenant.listing_id))
                    ?.rooms.find(r => r.name === tenant.room_name);
                const bed = room?.beds?.find(b => b.id === tenant.bed_slot);
                if (bed) {
                    if (payload.plannedEnd) bed.availableFrom = payload.plannedEnd;
                    else delete bed.availableFrom;
                }
            }
            const firstNextMonth = `${currentPhilippineDate().slice(0,7)}-01`;
            const [yy,mm] = firstNextMonth.split('-').map(Number);
            const nextMonthStart = new Date(Date.UTC(yy,mm,1)).toISOString().slice(0,10);
            // Keep every existing paid / historical installment as a financial record.
            for (const payment of rentRecords) {
                if (String(payment.tenancy_id) !== String(tenant.id) || payment.paid_at ||
                    payment.due_date < nextMonthStart) continue;
                const [y,m] = payment.due_date.slice(0,7).split('-').map(Number);
                payment.due_date = makeDueDate(y,m-1,payload.dueDay);
                payment.amount_due = payload.monthlyRent;
            }
            Object.assign(tenant,{tenant_name:payload.name,tenant_phone:payload.phone,
                tenant_email:payload.email,monthly_rent:payload.monthlyRent,
                due_day:payload.dueDay,planned_end_date:payload.plannedEnd});
            syncDemoRentPayments();
            refreshListingViews();
        }
        hbTenantEditingId = null;
        if (HomeboundStore.configured) await loadOwnerRentData();
        else renderAdminTables();
        const info = document.querySelector('#hbTenantRentDetails details[data-hb-tenant-section="info"]');
        if (info) info.open = true;
        refreshDashboardStats();renderAnalytics();
        showToast('Tenancy information updated.', 'success');
    } catch(err) {
        showToast(`Unable to update tenancy: ${err.message}`, 'error');
    } finally {
        if (save.isConnected) save.disabled = false;
    }
}


function openTenantRentDetails(tenancyId, paymentId = null) {
    const tenant = tenantRecords.find(t => String(t.id) === String(tenancyId));
    const overlay = document.getElementById('hbTenantRentModal');
    if (!tenant || !overlay) return;
    if (hbTenantRentOpenId === null) {
        hbTenantRentPreviousFocus = document.activeElement;
        hbTenantRentPreviousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
    }
    if (hbTenantRentOpenId !== String(tenant.id)) {
        hbTenantEditingId = null;
        // Reset collapsibles only when switching tenants, not on live payment refresh.
        document.getElementById('hbTenantRentDetails')?.replaceChildren();
    }
    hbTenantRentOpenId = String(tenant.id);
    overlay.hidden = false;
    renderRentTracker();
    const body = document.getElementById('hbTenantRentDetails');
    if (paymentId) {
        const history = body.querySelector('details[data-hb-tenant-section="payments"]');
        if (history) history.open = true;
        const paymentRow = [...body.querySelectorAll('[data-hb-payment-id]')]
            .find(el => el.dataset.hbPaymentId === String(paymentId));
        if (paymentRow) {
            paymentRow.scrollIntoView({block:'nearest'});
            paymentRow.classList.add('bg-emerald-50','ring-1','ring-emerald-400');
        }
    }
    overlay.querySelector('.hb-tenant-modal-close')?.focus({preventScroll:true});
}
function closeTenantRentDetails() {
    const modal = document.getElementById('hbTenantRentModal');
    if (modal) modal.hidden = true;
    if (hbTenantRentOpenId === null) return;
    hbTenantRentOpenId = null;
    hbTenantEditingId = null;
    document.getElementById('hbTenantRentDetails')?.replaceChildren();
    document.body.style.overflow = hbTenantRentPreviousOverflow;
    if (hbTenantRentPreviousFocus?.isConnected) {
        hbTenantRentPreviousFocus.focus({preventScroll:true});
    }
    hbTenantRentPreviousFocus = null;
}
// Retain the previous function name for any older callbacks that invoke it.
function toggleTenantPaymentHistory(tenancyId) { openTenantRentDetails(tenancyId); }

document.addEventListener('keydown', event => {
    if (hbTenantRentOpenId === null || hbConfirmActive) return;
    // A payment confirmation has its own Escape/Tab focus handling.
    if (event.key === 'Escape') {
        event.preventDefault();
        closeTenantRentDetails();
        return;
    }
    if (event.key === 'Tab') {
        const modal = document.getElementById('hbTenantRentModal');
        const focusable = [...modal.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled])')]
            .filter(element => element.getClientRects().length > 0);
        if (!focusable.length) return;
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault(); last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault(); first.focus();
        }
    }
});


/* HOMEBOUND per-tenancy QR access (opaque capability token, not personal data).
   Each LIVE token is generated once by PostgreSQL when a tenancy row is created.
   Local demo tokens are generated once per tenancy ID in browser storage. */
const HB_DEMO_RENTAL_TOKENS_KEY = 'homebound-demo-rental-tokens-v1';
const HB_DEMO_RENTAL_VIEW_PREFIX = 'homebound-demo-rental-view:';
const HB_RENTAL_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hbTenantQrToken(tenant) {
    if (HomeboundStore.configured) {
        const token = String(tenant.rental_qr_token || '');
        return HB_RENTAL_TOKEN_PATTERN.test(token) ? token : null;
    }
    if (HB_RENTAL_TOKEN_PATTERN.test(String(tenant.rental_qr_token || ''))) return tenant.rental_qr_token;
    const id = String(tenant.id);
    try {
        const all = JSON.parse(localStorage.getItem(HB_DEMO_RENTAL_TOKENS_KEY) || '{}');
        if (!HB_RENTAL_TOKEN_PATTERN.test(String(all[id] || ''))) {
            all[id] = crypto.randomUUID();
            localStorage.setItem(HB_DEMO_RENTAL_TOKENS_KEY, JSON.stringify(all));
        }
        tenant.rental_qr_token = all[id];
    } catch (error) {
        console.warn('Demo QR token persistence:', error);
        // Do not create a QR token that changes every redraw if storage is unavailable.
        return null;
    }
    return tenant.rental_qr_token;
}
function hbTenantQrLink(token) {
    // Optional deployment override: window.HOMEBOUND_PUBLIC_URL = 'https://your-site.example/index.html';
    // Do not point this at localhost if tenants will scan the code on phones.
    const root = String(window.HOMEBOUND_PUBLIC_URL || window.location.href);
    const link = new URL(root,window.location.href);
    link.search = '';
    link.hash = '';
    link.hash = 'tenant-rental=' + encodeURIComponent(token);
    return link.href;
}
function hbTenantQrDemoSnapshot(tenant, token) {
    if (HomeboundStore.configured) return;
    const payments = rentRecords.filter(p => String(p.tenancy_id) === String(tenant.id))
        .sort((a,b) => String(b.due_date).localeCompare(String(a.due_date)))
        .map(p => ({due_date:p.due_date, amount_due:Number(p.amount_due),
            paid_at:p.paid_at, status:assignedRentStatus(p)}));
    const payload = {tenant_name:tenant.tenant_name,property:lookupPropertyName(tenant.listing_id),
        room:tenant.room_name,bed:tenant.bed_slot,phone:tenant.tenant_phone,
        status:tenant.status, monthly_rent:Number(tenant.monthly_rent),due_day:tenant.due_day,
        move_in_date:tenant.start_date,planned_move_out_date:tenant.planned_end_date,
        actual_move_out_date:tenant.end_date,payments};
    try {localStorage.setItem(HB_DEMO_RENTAL_VIEW_PREFIX + token, JSON.stringify(payload));}
    catch (error) {console.warn('Demo QR snapshot unavailable:',error);}
}
function hbRenderTenantQrs(visibleTenants) {
    const cards = document.getElementById('adminPaymentsTable');
    if (!cards) return;
    const map = new Map(visibleTenants.map(t => [String(t.id),t]));
    for (const frame of cards.querySelectorAll('[data-hb-rental-qr-id]')) {
        const tenant = map.get(frame.dataset.hbRentalQrId);
        if (!tenant) continue;
        const token = hbTenantQrToken(tenant);
        if (!token) {
            frame.innerHTML = '<span class="hb-tenant-qr-error">QR not ready. Apply the tenant QR SQL migration and reload.</span>';
            continue;
        }
        hbTenantQrDemoSnapshot(tenant,token);
        try {
            if (!window.HomeboundQR) throw new Error('The local QR encoder was not loaded');
            const url = hbTenantQrLink(token);
            window.HomeboundQR.render(frame,url);
            frame.title = 'Scan for this tenant’s read-only rental information';
        } catch (error) {
            console.warn('Unable to render tenancy QR',error);
            frame.innerHTML = '<span class="hb-tenant-qr-error">Unable to draw QR code. Check js/homebound-qr.js.</span>';
        }
    }
}
function hbRentalFormatDate(date) {
    if (!/^\d{4}-\d{2}-\d{2}/.test(String(date||''))) return 'Not recorded';
    const part=String(date).slice(0,10).split('-');
    return `${part[1]}/${part[2]}/${part[0]}`;
}
async function hbOpenScannedRental() {
    const hash = new URLSearchParams(location.hash.startsWith('#') ? location.hash.slice(1) : location.hash);
    const token = hash.get('tenant-rental');
    if (!token) return false;
    const view=document.getElementById('hbRentalQrViewer');
    const content=document.getElementById('hbRentalQrContent');
    if (!view || !content) return true;
    view.hidden=false;
    const makeError = text => {content.replaceChildren(); const p=document.createElement('p');p.textContent=text;p.className='text-sm text-rose-700';content.appendChild(p);};
    if (!HB_RENTAL_TOKEN_PATTERN.test(token)) {
        makeError('This rental QR link is invalid. Ask your landlord for the correct code.');
        return true;
    }
    let info;
    try {
        if (HomeboundStore.configured) {
            const {data,error}=await HomeboundStore.getClient().rpc('homebound_tenant_rental_info',{p_token:token});
            if (error) throw error;
            info = data;
        } else {
            const stored = localStorage.getItem(HB_DEMO_RENTAL_VIEW_PREFIX + token);
            info=stored?JSON.parse(stored):null;
        }
    } catch (error) {
        makeError('Rental information could not be loaded. Check your connection and the tenant QR SQL migration.');
        console.warn('Tenant QR lookup failed:',error.message);
        return true;
    }
    if (!info || typeof info !== 'object' || Array.isArray(info)) {
        makeError(HomeboundStore.configured
            ? 'No tenancy was found for this QR code. Ask your landlord for a new private link.'
            : 'Local demo rental data can only be viewed in the same browser where the tenant card was created. For phone scanning, deploy HOMEBOUND with Supabase.');
        return true;
    }
    const field=(label,value)=>`<div class="hb-qr-pair"><small>${escHtml(label)}</small><strong>${escHtml(value??'Not recorded')}</strong></div>`;
    const rent = Number(info.monthly_rent || 0);
    const payments = Array.isArray(info.payments)?info.payments:[];
    // Strings returned by Supabase are escaped before being inserted into markup.
    content.innerHTML = `<h2>${escHtml(info.tenant_name || 'Tenant')}</h2>
      <p class="text-sm text-slate-600">${escHtml(info.property || 'Rental property')} · ${escHtml(info.room || 'Room')}</p>
      <div class="hb-qr-summary">
        ${field('Property',info.property)}${field('Room',info.room)}${field('Bed',info.bed || 'Not recorded')}
        ${field('Contact number',info.phone)}${field('Monthly rent',formatPeso(rent))}
        ${field('Rent due day',info.due_day ? `Day ${info.due_day} of each month` : 'Not recorded')}
        ${field('Move-in',hbRentalFormatDate(info.move_in_date))}
        ${field('Expected move-out',hbRentalFormatDate(info.planned_move_out_date))}
        ${field('Actual move-out',info.actual_move_out_date?hbRentalFormatDate(info.actual_move_out_date):'Not yet recorded')}
        ${field('Tenancy status',info.status || 'Not recorded')}
      </div>
      <h3>Monthly rent records</h3>
      ${payments.length ? `<div class="overflow-x-auto"><table><thead><tr><th>Due</th><th>Amount</th><th>Status</th></tr></thead><tbody>
       ${payments.map(p=>`<tr><td>${escHtml(hbRentalFormatDate(p.due_date))}</td><td>${escHtml(formatPeso(p.amount_due))}</td><td>${escHtml(p.status || 'Pending')}</td></tr>`).join('')}
       </tbody></table></div>` : '<p class="text-sm text-slate-500">No monthly rent records yet.</p>'}
      <p class="text-xs text-slate-500 mt-5">Read-only information. Payment collection is handled outside HOMEBOUND. Keep this private QR link secure; anyone with the code can view this record.</p>`;
    return true;
}

function renderRentTracker() {
    const body = document.getElementById('adminPaymentsTable');
    if (!body) return;

    // Use the exact same payment list and indices as togglePaymentStatus() and
    // previewRentReminder(), retaining the original payment-management behavior.
    const all = getPaymentViewRecords();
    const indexed = all.map((payment, index) => ({payment,index}));
    const byTenant = new Map();
    for (const item of indexed) {
        if (!byTenant.has(item.payment.tenantId)) byTenant.set(item.payment.tenantId, []);
        byTenant.get(item.payment.tenantId).push(item);
    }
    // Only active tenants use the payment filter; Archive is searchable without filters.
    const paymentFilter = hbTenantArchiveView ? 'all' : (document.getElementById('paymentStatusFilter')?.value || 'all');
    const searchText = (document.getElementById('hbTenantSearch')?.value || '').trim().toLocaleLowerCase();
    const filters = document.getElementById('hbTenantSearchFilters');
    if (filters) filters.classList.toggle('is-archive', hbTenantArchiveView);
    const search = document.getElementById('hbTenantSearch');
    if (search) {
        search.placeholder = hbTenantArchiveView ? 'Search archived tenants, properties, rooms...' : 'Search tenants, properties, rooms...';
        search.setAttribute('aria-label', hbTenantArchiveView ? 'Search archived tenancies' : 'Search current tenants');
    }
    const archivedCount = tenantRecords.filter(hbTenantIsArchived).length;
    const archiveToggle = document.getElementById('hbTenantArchiveToggle');
    if (archiveToggle) {
        archiveToggle.setAttribute('aria-pressed', String(hbTenantArchiveView));
        archiveToggle.setAttribute('aria-label', hbTenantArchiveView ? 'Back to current tenants' : `View Archive, ${archivedCount} tenants`);
        archiveToggle.title = hbTenantArchiveView ? 'Back to current tenants' : 'View archived tenants';
        archiveToggle.querySelector('i').className = hbTenantArchiveView ? 'fa-solid fa-arrow-left' : 'fa-solid fa-folder-closed';
        archiveToggle.querySelector('span').textContent = hbTenantArchiveView ? 'Back to Tenants' : `Archive (${archivedCount})`;
    }
    const titleNode = document.getElementById('hbTenantListHeading');
    if (titleNode) titleNode.textContent = hbTenantArchiveView ? 'Archived Tenancies' : 'Tenants & Monthly Rent';
    const subtitleNode = document.getElementById('hbTenantListDescription');
    if (subtitleNode) subtitleNode.textContent = hbTenantArchiveView
        ? 'Previously ended and manually archived tenancies. All historical payments remain available.'
        : 'Open a tenant card to view full tenancy information, rent dues, and payment history.';
    const tenants = tenantRecords
        .filter(tenant => hbTenantIsArchived(tenant) === hbTenantArchiveView)
        .filter(tenant => {
            if (!searchText) return true;
            const searchable = [
                tenant.tenant_name, tenant.tenant_phone, tenant.tenant_email,
                lookupPropertyName(tenant.listing_id), tenant.room_name, tenant.bed_slot
            ].map(value => String(value || '').toLocaleLowerCase()).join(' ');
            return searchable.includes(searchText);
        })
        .filter(tenant => paymentFilter === 'all' || (byTenant.get(tenant.id) || [])
            .some(({payment}) => payment.status.toLowerCase() === paymentFilter))
        .sort((a,b) => Number(b.status === 'Active') - Number(a.status === 'Active') ||
            String(b.end_date || b.start_date || '').localeCompare(String(a.end_date || a.start_date || '')) ||
            String(a.tenant_name).localeCompare(String(b.tenant_name)));

    function pickDue(items) {
        const matching = paymentFilter === 'all' ? items : items.filter(({payment}) => payment.status.toLowerCase() === paymentFilter);
        const overdue = matching.filter(({payment}) => payment.status === 'Overdue').sort((a,b)=>a.payment.dueDate.localeCompare(b.payment.dueDate));
        if (overdue.length) return overdue[0];
        const pending = matching.filter(({payment}) => payment.status === 'Pending').sort((a,b)=>a.payment.dueDate.localeCompare(b.payment.dueDate));
        if (pending.length) return pending[0];
        return matching.find(({payment}) => payment.status === 'Paid') || null;
    }
    const statusBadge = status => `<span class="inline-flex rounded-full border border-slate-200 bg-white px-2 py-1 text-[10px] font-bold text-slate-700">${escHtml(status)}</span>`;
    function tenureLength(tenant) {
        if (!tenant.start_date || (tenant.status === 'Ended' && !tenant.end_date)) return 'Not available';
        const start = Date.parse(`${tenant.start_date}T00:00:00Z`);
        const end = Date.parse(`${tenant.status === 'Ended' ? tenant.end_date : currentPhilippineDate()}T00:00:00Z`);
        if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 'Not available';
        const days = Math.round((end-start)/86400000);
        return `${days} day${days === 1 ? '' : 's'}`;
    }
    function paymentActions(item) {
        if (!item) return '';
        const {payment,index} = item;
        return `${payment.status !== 'Paid'
            ? `<button type="button" onclick="previewRentReminder(${index})" class="simple-icon-btn" title="Preview rent reminder" aria-label="Preview rent reminder"><i class="fa-solid fa-bell" aria-hidden="true"></i></button>` : ''}
            <button type="button" onclick="togglePaymentStatus(${index})" class="simple-icon-btn" title="${payment.status === 'Paid' ? 'Undo paid status' : 'Mark as paid'}" aria-label="${payment.status === 'Paid' ? 'Undo paid status' : 'Mark as paid'}"><i class="fa-solid fa-${payment.status === 'Paid' ? 'rotate-left' : 'check'}" aria-hidden="true"></i></button>`;
    }

    // Cards summarize the tenancy without removing any details or payment actions.
    body.innerHTML = tenants.length ? tenants.map(tenant => {
        const items = byTenant.get(tenant.id) || [];
        const focus = pickDue(items);
        const due = focus?.payment;
        const listing = dormsData.find(d => String(d.id) === String(tenant.listing_id));
        const propertyName = lookupPropertyName(tenant.listing_id);
        const overdueCount = items.filter(({payment}) => payment.status === 'Overdue').length;
        return `<article role="listitem" class="hb-tenant-card" data-hb-tenant-id="${escHtml(tenant.id)}">
            <div class="hb-tenant-card-main">
              <div class="hb-tenant-card-heading">
                <h4 class="hb-tenant-card-name"><button type="button" onclick="openTenantRentDetails('${escHtml(tenant.id)}')">${escHtml(tenant.tenant_name || 'Tenant')}</button></h4>
                <div class="hb-tenant-card-actions">
                  <button type="button" class="hb-tenant-view-btn" onclick="openTenantRentDetails('${escHtml(tenant.id)}')"
                    title="View tenant rent details" aria-label="View tenant details for ${escHtml(tenant.tenant_name || 'Tenant')}" aria-haspopup="dialog">
                    <i class="fa-solid fa-eye" aria-hidden="true"></i>
                  </button>
                  ${tenant.status === 'Active' ? `<button type="button" class="hb-tenant-archive-icon" onclick="setTenantArchived('${escHtml(tenant.id)}', ${hbTenantIsArchived(tenant) ? 'false' : 'true'})"
                    title="${hbTenantIsArchived(tenant) ? 'Restore tenant' : 'Archive tenant'}" aria-label="${hbTenantIsArchived(tenant) ? 'Restore' : 'Archive'} ${escHtml(tenant.tenant_name || 'tenant')}">
                    <i class="fa-solid fa-${hbTenantIsArchived(tenant) ? 'box-open' : 'box-archive'}" aria-hidden="true"></i>
                  </button>` : ''}
                </div>
              </div>
              <p class="hb-tenant-card-line"><i class="fa-solid fa-phone" aria-hidden="true"></i><span>${escHtml(tenant.tenant_phone || 'Phone not recorded')}</span></p>
              <p class="hb-tenant-card-line"><i class="fa-solid fa-building" aria-hidden="true"></i><span>${escHtml(propertyName)}</span></p>
              <p class="hb-tenant-card-line"><i class="fa-solid fa-bed" aria-hidden="true"></i><span>${escHtml(tenant.room_name || 'Room not recorded')}</span></p>
              <div class="hb-tenant-finance-row">
                <div class="hb-tenant-summary" aria-label="Rent and payment summary">
                  <div class="hb-tenant-summary-item is-rent"><small>Monthly rent</small><strong>${escHtml(formatPeso(tenant.monthly_rent))}</strong></div>
                  <div class="hb-tenant-summary-item"><small>Relevant due</small><strong>${escHtml(due ? hbRentalFormatDate(due.dueDate) : 'No due')}</strong></div>
                  <div class="hb-tenant-summary-item${due?.status === 'Overdue' ? ' is-overdue' : ''}"><small>Due status</small><strong>${escHtml(due?.status || 'No dues')}</strong></div>
                </div>
                <div class="hb-tenant-qr-frame" data-hb-rental-qr-id="${escHtml(tenant.id)}"
                  role="img" aria-label="Unique QR code for ${escHtml(tenant.tenant_name || 'Tenant')}"
                  title="Scan to view this tenant's read-only rental information"></div>
              </div>
            </div>
        </article>`;
    }).join('') : `<p class="hb-tenant-empty">${searchText
        ? 'No tenants match your search.'
        : hbTenantArchiveView ? 'No archived tenancies yet.'
        : paymentFilter === 'all' ? 'No current tenants yet. Assign a tenant from My Property Listings.'
        : 'No current tenants match the selected payment status.'}</p>`;

    hbRenderTenantQrs(tenants);

    // Keep the existing summary data source and calculations unchanged.
    const active = tenantRecords.filter(t => t.status === 'Active');
    const ended = tenantRecords.filter(t => t.status === 'Ended');
    const unpaid = all.filter(p => p.status !== 'Paid');
    const overdue = all.filter(p => p.status === 'Overdue');
    const blocks = [
        ['Active / Ended', `${active.length} / ${ended.length}`, 'Current / archived tenancies'],
        ['Unpaid Dues', formatPeso(unpaid.reduce((sum,p) => sum+p.amount,0)), 'Pending and overdue'],
        ['Overdue Dues', formatPeso(overdue.reduce((sum,p) => sum+p.amount,0)), `${overdue.length} overdue records`]
    ];
    const summary = document.getElementById('rentTrackerSummary');
    if (summary) summary.innerHTML = blocks.map(([title,value,detail]) => `<div class="bg-slate-50 border border-slate-200 rounded-xl p-3"><p class="text-[10px] text-slate-500 font-bold uppercase">${escHtml(title)}</p><p class="text-xl font-black text-slate-900 mt-1">${escHtml(value)}</p><p class="text-[10px] text-slate-500 mt-1">${escHtml(detail)}</p></div>`).join('');

    // The modal always uses the full payment history, even when a card filter
    // restricts the visible grid, matching the original expanded row behavior.
    if (hbTenantRentOpenId !== null) {
        const tenant = tenantRecords.find(t => String(t.id) === hbTenantRentOpenId);
        if (!tenant) { closeTenantRentDetails(); return; }
        const items = byTenant.get(tenant.id) || [];
        const propName = lookupPropertyName(tenant.listing_id);
        document.getElementById('hbTenantRentTitle').textContent = tenant.tenant_name || 'Tenant details';
        document.getElementById('hbTenantRentSubtitle').textContent = `${propName} • ${tenant.room_name || 'Room'}`;
        const pairs = [
            ['Property',propName],['Room',tenant.room_name || 'Not recorded'],
            ['Assigned bed',tenant.bed_slot || 'Not recorded'],
            ['Start date',tenant.start_date || 'Not recorded'],
            ['End date',tenant.end_date || (tenant.status === 'Active' ? 'Ongoing' : 'Not recorded')],
            ['Expected move-out',tenant.planned_end_date || 'Not specified'],
            ['Tenancy length',tenureLength(tenant)],
            ['Monthly due day',tenant.due_day || 'Not recorded'],
            ['Rent',formatPeso(tenant.monthly_rent)],
            ['Phone',tenant.tenant_phone || 'Not recorded'],
            ['Email',tenant.tenant_email || 'Not recorded'],
            ['Recorded payments',items.length]
        ];
        const overdueCount = items.filter(({payment}) => payment.status === 'Overdue').length;
        const detailsRoot = document.getElementById('hbTenantRentDetails');
        const tenancyExpanded = Boolean(detailsRoot.querySelector('details[data-hb-tenant-section="info"]')?.open);
        const paymentsExpanded = Boolean(detailsRoot.querySelector('details[data-hb-tenant-section="payments"]')?.open);
        const editing = hbTenantEditingId === String(tenant.id) && tenant.status === 'Active';
        // Never replace user-entered values during background payment refreshes.
        if (editing && detailsRoot.querySelector('#hbTenantEditForm')) return;
        const editFields = editing ? `
            <form id="hbTenantEditForm" class="hb-tenant-edit-form" onsubmit="submitTenantEdit(event)">
              <div class="hb-tenant-edit-grid">
                <label><span>Tenant full name <span aria-hidden="true" class="text-red-600">*</span></span><input id="hbTenantEditName" name="tenantName" class="input-editor" value="${escHtml(tenant.tenant_name || '')}" required minlength="2" maxlength="150" autocomplete="name"></label>
                <label><span>Phone number <span aria-hidden="true" class="text-red-600">*</span></span><input name="tenantPhone" class="input-editor" type="tel" value="${escHtml(tenant.tenant_phone || '')}" required minlength="7" maxlength="35" autocomplete="tel"></label>
                <label><span>Email <span aria-hidden="true" class="text-red-600">*</span></span><input name="tenantEmail" class="input-editor" type="email" value="${escHtml(tenant.tenant_email || '')}" required maxlength="250" autocomplete="email"></label>
                <label><span>Monthly rent (₱) <span aria-hidden="true" class="text-red-600">*</span></span><input name="monthlyRent" class="input-editor" type="number" min="0.01" max="10000000" step="0.01" value="${escHtml(tenant.monthly_rent)}" required></label>
                <label><span>Monthly due day <span aria-hidden="true" class="text-red-600">*</span></span><input name="dueDay" class="input-editor" type="number" min="1" max="31" step="1" value="${escHtml(tenant.due_day)}" required></label>
                <label>Expected move-out date <span class="hb-tenant-edit-optional">Optional</span><input name="plannedEnd" class="input-editor" type="date" min="${currentPhilippineDate()}" value="${escHtml(tenant.planned_end_date || '')}"></label>
              </div>
              <p class="hb-tenant-edit-note">Property, room, assigned bed, move-in date, and tenancy status remain unchanged. Updated rent terms affect unpaid installments from next month; past and paid records are preserved.</p>
              <div class="hb-tenant-edit-actions">
                <button type="button" class="hb-tenant-edit-cancel" onclick="cancelTenantEdit()">Cancel</button>
                <button type="submit" class="hb-tenant-edit-save"><i class="fa-solid fa-check" aria-hidden="true"></i> Save Changes</button>
              </div>
            </form>` : `<div class="hb-tenant-details-grid">${pairs.map(([label,value])=>`<div class="hb-tenant-detail-pair"><small>${escHtml(label)}</small><span>${escHtml(value)}</span></div>`).join('')}</div>`;
        detailsRoot.innerHTML = `
            <details class="hb-tenant-block" data-hb-tenant-section="info" ${tenancyExpanded || editing ? 'open' : ''}>
                <summary>
                    <h3 id="hbTenantInfoHeading"><i class="fa-solid fa-address-card mr-2 text-green-700" aria-hidden="true"></i>Tenancy information</h3>
                    <div class="hb-tenant-toggle-meta">${statusBadge(tenant.status === 'Active' ? 'Active' : 'Ended')}
                        <i class="hb-tenant-chevron fa-solid fa-chevron-down" aria-hidden="true"></i></div>
                </summary>
                <div class="hb-tenant-collapsible-content hb-tenant-info-content${tenant.status === 'Active' && !editing ? ' has-tenant-edit' : ''}">
                    ${tenant.status === 'Active' && !editing ? `<button type="button" onclick="event.preventDefault(); event.stopPropagation(); openTenantEdit('${escHtml(tenant.id)}')" class="hb-tenant-edit-trigger" title="Edit Tenancy Information" aria-label="Edit Tenancy Information"><i class="fa-solid fa-pen-to-square" aria-hidden="true"></i></button>` : ''}
                    ${editFields}
                </div>
            </details>
            <details class="hb-tenant-block" data-hb-tenant-section="payments" ${paymentsExpanded ? 'open' : ''}>
                <summary>
                    <h3 id="hbTenantPaymentsHeading"><i class="fa-solid fa-receipt mr-2 text-green-700" aria-hidden="true"></i>Monthly payment history</h3>
                    <div class="hb-tenant-toggle-meta"><span>${items.length} installment${items.length === 1 ? '' : 's'}${overdueCount ? ` · ${overdueCount} overdue` : ''}</span>
                        <i class="hb-tenant-chevron fa-solid fa-chevron-down" aria-hidden="true"></i></div>
                </summary>
                <div class="hb-tenant-collapsible-content">
                  ${items.length ? `<div class="overflow-x-auto"><table class="hb-tenant-dues-table"><thead><tr><th>Due Date</th><th>Amount</th><th>Status</th><th>Actions</th></tr></thead>
                    <tbody>${items.map(item => `<tr data-hb-payment-id="${escHtml(item.payment.id)}"><td>${escHtml(item.payment.dueDate)}</td><td class="font-semibold">${escHtml(formatPeso(item.payment.amount))}</td><td>${statusBadge(item.payment.status)}</td><td><div class="inline-flex flex-wrap justify-end gap-2">${paymentActions(item)}</div></td></tr>`).join('')}</tbody>
                    </table></div>` : '<p class="text-sm text-slate-500">No monthly rent records have been generated yet.</p>'}
                </div>
            </details>
            ${tenant.status === 'Active' ? `<section class="flex flex-wrap justify-end pt-4"><button type="button" onclick="endTenantAssignment('${escHtml(tenant.id)}')" class="inline-flex items-center gap-2 px-4 py-2 border border-rose-200 rounded-lg text-xs font-bold text-rose-700 bg-white hover:bg-rose-50"><i class="fa-solid fa-door-open" aria-hidden="true"></i> End tenancy</button></section>` : ''}`;
    }
}

function updateTenantRoomChoices(preferred = null) {
    const listingId = document.getElementById('tenantListing').value;
    const listing = getOwnerListings().find(d => d.id === listingId);
    const roomSelect = document.getElementById('tenantRoom');
    const rooms = listing?.rooms.filter(r => isRoomAvailable(r.status) &&
        availableRentalSlots(listingId,r) > 0) || [];
    roomSelect.innerHTML = rooms.length ? rooms.map((r,i)=>`<option value="${escHtml(r.name)}">${escHtml(r.name)} · ${escHtml(formatPeso(r.price))}/mo</option>`).join('')
        : '<option value="">No available rooms</option>';
    if (preferred && rooms.some(r=>r.name===preferred)) roomSelect.value=preferred;
    updateTenantRoomRate();
}
// A reservation's agreed rental terms are the source of truth when an owner
// opens tenant assignment for that same property, room, and individual bed.
// Approved future reservations still activate via the existing scheduled RPC;
// opening this form must never start rent or occupy the bed early.
let hbTenantReservationContextId = null;
function hbPreviousCheckoutDay(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return '';
    const day = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(day.getTime())) return '';
    day.setUTCDate(day.getUTCDate() - 1);
    return day.toISOString().slice(0,10);
}
function hbAutofillApprovedReservationTerms(preferredId = null) {
    const banner = document.getElementById('tenantFromApprovedReservation');
    const listingId = document.getElementById('tenantListing')?.value;
    const roomName = document.getElementById('tenantRoom')?.value;
    const bedId = document.getElementById('tenantBedSlot')?.value;
    const previouslyLinked = Boolean(hbTenantReservationContextId);
    const matches = typeof hbAdvanceOwnerRecords !== 'undefined' && Array.isArray(hbAdvanceOwnerRecords)
      ? hbAdvanceOwnerRecords : [];
    const r = matches.find(row => row.status === 'Approved' &&
      (!preferredId || String(row.id) === String(preferredId)) &&
      String(row.listing_id || row.listingId) === String(listingId) &&
      String(row.room_name || row.roomName) === String(roomName) &&
      String(row.bed_slot || row.bedSlot) === String(bedId) &&
      !(row.activated_tenancy_id || row.activated) &&
      Number(row.monthly_rent ?? row.monthlyRent)>0 &&
      Number.isInteger(Number(row.due_day ?? row.dueDay)));
    hbTenantReservationContextId = r ? String(r.id) : null;
    if (banner) { banner.classList.toggle('hidden', !r); banner.textContent=''; }
    const submit = document.getElementById('tenantAssignSubmit');
    const rent = document.getElementById('tenantMonthlyRent');
    const due = document.getElementById('tenantDueDay');
    if (rent) rent.readOnly = Boolean(r);
    if (due) due.readOnly = Boolean(r);
    if (!r) {
        if (previouslyLinked) {
            document.getElementById('tenantFullName').value='';
            document.getElementById('tenantPhone').value='';
            document.getElementById('tenantEmail').value='';
            document.getElementById('tenantMoveIn').value=currentPhilippineDate();
            document.getElementById('tenantPlannedEnd').value='';
            const listing = getOwnerListings().find(d=>String(d.id)===String(listingId));
            const room = listing?.rooms.find(x=>x.name===roomName);
            if (rent) rent.value = room ? String(Number(room.price)) : '';
            if (due) due.value=String(Number(currentPhilippineDate().slice(8,10)));
        }
        if (submit) submit.disabled=false;
        return false;
    }
    const start = String(r.move_in_date || r.moveIn || '');
    const checkout = String(r.move_out_date || r.moveOut || '');
    const monthly = Number(r.monthly_rent ?? r.monthlyRent);
    const dueDay = Number(r.due_day ?? r.dueDay);
    document.getElementById('tenantFullName').value = r.student_name || r.studentName || '';
    document.getElementById('tenantPhone').value = r.student_phone || r.studentPhone || '';
    document.getElementById('tenantEmail').value = r.student_email || r.studentEmail || '';
    if (start) document.getElementById('tenantMoveIn').value = start;
    const planned = document.getElementById('tenantPlannedEnd');
    const endDay = hbPreviousCheckoutDay(checkout);
    if (planned && endDay) { planned.min = start > currentPhilippineDate() ? start : currentPhilippineDate(); planned.value = endDay; }
    if (rent && Number.isFinite(monthly) && monthly > 0) rent.value = String(monthly);
    if (due && Number.isInteger(dueDay) && dueDay >= 1 && dueDay <= 31) due.value = String(dueDay);
    const future = start > currentPhilippineDate();
    if (banner) {
        banner.innerHTML = `<strong><i class="fa-solid fa-file-invoice-dollar" aria-hidden="true"></i> Agreed reservation rent terms</strong>`+
          `<span class="block mt-1">${escHtml(r.student_name || r.studentName || 'Student')} · ${escHtml(roomName)} / ${escHtml(bedId)}</span>`+
          `<span class="block">${escHtml(typeof formatPeso === 'function' ? formatPeso(monthly) : '₱'+monthly)} per month · Due day ${escHtml(String(dueDay))}</span>`+
          `<span class="block mt-1">Reserved stay: ${escHtml(start)} to ${escHtml(checkout)} (checkout)</span>`+
          `<span class="block mt-2 font-semibold">${future ? 'Scheduled tenancy activates automatically at move-in. Manual assignment is disabled until that date.' : 'Move-in date reached: assignment may be completed if the scheduled activation has not already created the tenancy.'}</span>`;
    }
    if (submit) submit.disabled = future;
    return true;
}
function openTenantAssignmentFromReservation(reservationId) {
    const records = typeof hbAdvanceOwnerRecords !== 'undefined' ? hbAdvanceOwnerRecords : [];
    const reservation = records.find(r=>String(r.id)===String(reservationId) && r.status==='Approved' && !(r.activated_tenancy_id || r.activated));
    if (!reservation) { showToast('This reservation is no longer awaiting move-in.', 'error'); return; }
    const propertyId = reservation.listing_id || reservation.listingId;
    const roomName = reservation.room_name || reservation.roomName;
    const bedId = reservation.bed_slot || reservation.bedSlot;
    openTenantAssignmentModal(null, propertyId);
    const modal = document.getElementById('modalTenantAssignment');
    if (!modal || modal.classList.contains('hidden')) return;
    const room = document.getElementById('tenantRoom');
    if (![...room.options].some(o=>o.value===roomName)) {
        closeModal('modalTenantAssignment');
        showToast('The reserved room is no longer assignable. Check its tenancy status.', 'error');return;
    }
    room.value=roomName;
    updateTenantRoomRate();
    const bed = document.getElementById('tenantBedSlot');
    if (![...bed.options].some(o=>o.value===bedId)) {
        closeModal('modalTenantAssignment');
        showToast('The reserved bed is no longer assignable. It may already be occupied.', 'error');return;
    }
    bed.value=bedId;
    hbAutofillApprovedReservationTerms(reservationId);
}
function updateTenantRoomRate() {
    const listing = getOwnerListings().find(d=>d.id===document.getElementById('tenantListing').value);
    const room = listing?.rooms.find(r=>r.name===document.getElementById('tenantRoom').value);
    document.getElementById('tenantMonthlyRent').value = room ? String(Math.round(Number(room.price))) : '';
    const select = document.getElementById('tenantBedSlot');
    const available = room ? displayBedSlots(room).filter(b=>b.status==='Available') : [];
    select.innerHTML = available.length ? available.map(b => `<option value="${escHtml(b.id)}">${escHtml(b.id.replace('bed-','Bed '))} — Available</option>`).join('')
        : '<option value="">No vacant beds</option>';
    if (document.getElementById('modalTenantAssignment') && !document.getElementById('modalTenantAssignment').classList.contains('hidden')) hbAutofillApprovedReservationTerms();
}
function openTenantAssignmentModal(holdIndex = null, preferredListingId = null) {
    // Starting a new assignment resets any return path from a previous session.
    hbOwnerManagementReturn = null;
    syncOwnerManagementBackButtons();
    if (HomeboundStore.configured && !activeOwner) {
        showToast('Sign in as an approved landlord to assign a tenant.', 'error'); return;
    }
    const listings = getOwnerListings();
    const select = document.getElementById('tenantListing');
    const available = listings.filter(d=>d.rooms.some(r=>isRoomAvailable(r.status) &&
        availableRentalSlots(d.id,r)>0));
    if (!available.length) {
        showToast('Create a listing with an available room before assigning a tenant.', 'error'); return;
    }
    let hold = holdIndex === null ? null : getOwnerHoldList()[holdIndex];
    if (hold && hold.status !== 'Confirmed Visit') {
        showToast('Approve the student visitation first, then assign the rental.', 'error'); return;
    }
    const holdListingId = hold?.listing_id || listings.find(d=>d.title===hold?.dormTitle)?.id;
    const propertyId = holdListingId || preferredListingId || available[0].id;
    if (!available.some(d=>d.id===propertyId)) {
        showToast('The selected room has no available rental slots.', 'error'); return;
    }
    document.getElementById('tenantAssignmentForm').reset();
    hbTenantReservationContextId = null;
    const acceptedBanner = document.getElementById('tenantFromApprovedReservation');
    if (acceptedBanner) acceptedBanner.classList.add('hidden');
    document.getElementById('tenantMonthlyRent').readOnly = false;
    document.getElementById('tenantDueDay').readOnly = false;
    document.getElementById('tenantAssignSubmit').disabled = false;
    pendingRentalHoldId = hold?.id || null;
    select.innerHTML = available.map(d=>`<option value="${escHtml(d.id)}">${escHtml(d.title)}</option>`).join('');
    select.value=propertyId;
    updateTenantRoomChoices(hold?.room_name || hold?.roomName);
    if (hold && document.getElementById('tenantRoom').value !== (hold.room_name || hold.roomName)) {
        showToast('The held room is not available for a new tenancy.', 'error'); return;
    }
    document.getElementById('tenantFullName').value=hold?.student_name || hold?.studentName || '';
    document.getElementById('tenantPhone').value=hold?.student_phone || hold?.studentPhone || '';
    document.getElementById('tenantEmail').value=hold?.student_email || hold?.studentEmail || '';
    const today=currentPhilippineDate();
    document.getElementById('tenantMoveIn').value=today;
    const planned=document.getElementById('tenantPlannedEnd');
    planned.value='';
    planned.min=today;
    planned.max=localDateISO(new Date(Date.now()+730*86400000));
    document.getElementById('tenantMoveIn').onchange=()=>{
        planned.min=document.getElementById('tenantMoveIn').value>today?document.getElementById('tenantMoveIn').value:today;
        if(planned.value && planned.value<planned.min)planned.value='';
    };
    document.getElementById('tenantDueDay').value=String(Number(today.slice(8,10)));
    const linked = document.getElementById('tenantAssignedFromHold');
    linked.classList.toggle('hidden',!hold);
    linked.textContent=hold ? `Based on confirmed visitation: ${hold.student_name || hold.studentName} — ${hold.room_name || hold.roomName}` : '';
    // If started from a specific hold, freeze the exact room and property.
    select.disabled=Boolean(hold);
    document.getElementById('tenantRoom').disabled=Boolean(hold);
    document.getElementById('modalTenantAssignment').classList.remove('hidden');
    if (!hold) hbAutofillApprovedReservationTerms();
}
function updateDemoRoomOccupancy(listingId,roomName) {
    const listing=dormsData.find(d=>d.id===listingId);
    const room=listing?.rooms.find(r=>r.name===roomName);
    if (!room) return;
    syncBedCountStatus(room);
    listing.lastUpdated='Updated just now';
}
function makeDueDate(year,monthZero,dueDay) {
    const monthLength=new Date(Date.UTC(year,monthZero+1,0)).getUTCDate();
    return `${year}-${String(monthZero+1).padStart(2,'0')}-${String(Math.min(dueDay,monthLength)).padStart(2,'0')}`;
}
function syncDemoRentPayments() {
    const today=currentPhilippineDate();
    const [y,m]=today.split('-').map(Number);
    // Generate past periods since lease start, and the next month, without duplicates.
    tenantRecords.forEach(t=>{
        let start=new Date(`${t.start_date}T12:00:00Z`);
        if (Number.isNaN(start.getTime())) return;
        let year=start.getUTCFullYear(),month=start.getUTCMonth();
        // Same limit as server-side schedule generation: previous 24 months.
        const oldest=new Date(Date.UTC(y,m-1-24,1));
        if (new Date(Date.UTC(year,month,1)) < oldest) {
            year=oldest.getUTCFullYear(); month=oldest.getUTCMonth();
        }
        for (let counter=0;counter<28;counter++) {
            const monthDate=new Date(Date.UTC(year,month,1));
            if (monthDate > new Date(Date.UTC(y,m,1))) break; // next month included
            const due=makeDueDate(year,month,Number(t.due_day));
            if (due >= t.start_date && (!t.end_date || due<=t.end_date) &&
                !rentRecords.some(r=>r.tenancy_id===t.id && r.due_date.slice(0,7)===due.slice(0,7))) {
                rentRecords.push({id:crypto.randomUUID(),tenancy_id:t.id,
                    due_date:due,amount_due:t.monthly_rent,paid_at:null});
            }
            month++;if(month===12){month=0;year++;}
        }
    });
}
async function submitTenantAssignment(event) {
    event.preventDefault();
    const form=document.getElementById('tenantAssignmentForm');
    homeboundRequireFormEmails();
    if (!form.reportValidity()) return;
    const id=document.getElementById('tenantListing').value;
    const roomName=document.getElementById('tenantRoom').value;
    const listing=getOwnerListings().find(d=>d.id===id);
    const room=listing?.rooms.find(r=>r.name===roomName);
    if (!room || !isRoomAvailable(room.status)) {
        showToast('Select an available room to continue.', 'error');return;
    }
    const bedSlot = document.getElementById('tenantBedSlot').value;
    if (!bedSlot || !displayBedSlots(room).some(b => b.id===bedSlot && b.status==='Available')) {
        showToast('Choose an available individual bed slot.', 'error'); return;
    }
    const payload={listingId:id,roomName,bedSlot,
        tenantName:document.getElementById('tenantFullName').value.trim(),
        phone:document.getElementById('tenantPhone').value.trim(),
        email:document.getElementById('tenantEmail').value.trim(),
        startDate:document.getElementById('tenantMoveIn').value,
        dueDay:Number(document.getElementById('tenantDueDay').value),
        monthlyRent:Number(document.getElementById('tenantMonthlyRent').value),
        holdId:pendingRentalHoldId,
        plannedEndDate: document.getElementById('tenantPlannedEnd')?.value || null};
    const approvedMatch = (typeof hbAdvanceOwnerRecords !== 'undefined' ? hbAdvanceOwnerRecords : []).find(r =>
        r.status==='Approved' && !(r.activated_tenancy_id || r.activated) &&
        String(r.listing_id || r.listingId)===String(id) &&
        String(r.room_name || r.roomName)===String(roomName) &&
        String(r.bed_slot || r.bedSlot)===String(bedSlot));
    if (approvedMatch) {
        const agreedStart=String(approvedMatch.move_in_date||approvedMatch.moveIn||'');
        const agreedEnd=String(approvedMatch.move_out_date||approvedMatch.moveOut||'');
        if (currentPhilippineDate() < agreedStart) {
            showToast('This approved reservation activates automatically on its move-in date. Do not assign it early.', 'error');return;
        }
        if (payload.startDate!==agreedStart || payload.plannedEndDate!==hbPreviousCheckoutDay(agreedEnd) ||
            payload.email.toLowerCase()!==String(approvedMatch.student_email||approvedMatch.studentEmail||'').toLowerCase() ||
            Math.abs(payload.monthlyRent - Number(approvedMatch.monthly_rent ?? approvedMatch.monthlyRent))>0.001 ||
            payload.dueDay!==Number(approvedMatch.due_day ?? approvedMatch.dueDay)) {
            showToast('Keep the approved reservation dates, student and rent terms unchanged when assigning this bed.', 'error');return;
        }
    }
    if (!payload.plannedEndDate) {showToast('Expected move-out date is required for future vacancy records.', 'error');return;}
    if (payload.plannedEndDate < currentPhilippineDate() || payload.plannedEndDate > localDateISO(new Date(Date.now()+730*86400000))) {showToast('Expected move-out date must be within the next two years.','error');return;}
    if (payload.plannedEndDate && payload.plannedEndDate < payload.startDate) {
        showToast('Expected move-out must not be before the move-in date.','error');return;
    }
    if (payload.phone.length<7 || !Number.isInteger(payload.dueDay) ||
        payload.dueDay<1 || payload.dueDay>31 || (!Number.isFinite(payload.monthlyRent) || Math.round(payload.monthlyRent*100)/100 !== payload.monthlyRent) ||
        payload.monthlyRent<=0 || payload.monthlyRent>10000000) {
        showToast('Check the tenant phone, due day and monthly rent.', 'error');return;
    }
    if (pendingRentalHoldId) {
        const hold=getOwnerHoldList().find(h=>h.id===pendingRentalHoldId);
        if (!hold || hold.status !== 'Confirmed Visit') {
            showToast('The related hold is no longer confirmed.', 'error');return;
        }
    }
    const submit=document.getElementById('tenantAssignSubmit');
    submit.disabled=true;submit.textContent='Saving rental…';
    try {
        if (HomeboundStore.configured) {
            await HomeboundStore.assignTenant(payload);
            await Promise.all([loadListings(),loadOwnerHolds()]);
            await loadOwnerRentData();
        } else {
            if (availableRentalSlots(id,room)<=0)
                throw new Error('This room or bedspace is fully assigned.');
            const advanceMatch=hbDemoAdvance?.find(r=>r.listingId===id && r.roomName===roomName && r.bedSlot===bedSlot && r.status==='Approved');
            if (advanceMatch && (advanceMatch.email.toLowerCase()!==payload.email.toLowerCase() || payload.startDate < advanceMatch.moveIn))
                throw new Error('This bed has an approved advance reservation for another student.');
            if (advanceMatch) {
                advanceMatch.status='Fulfilled';
                const reserved=room.beds.find(b=>b.id===bedSlot);
                if(reserved) delete reserved.reservedFor;
            }
            tenantRecords.push({id:crypto.randomUUID(),listing_id:id,room_name:roomName,
                bed_slot:bedSlot,
                tenant_name:payload.tenantName,tenant_phone:payload.phone,
                tenant_email:payload.email,monthly_rent:payload.monthlyRent,
                start_date:payload.startDate,due_day:payload.dueDay,status:'Active',
                end_date:null,planned_end_date:payload.plannedEndDate,announcement_token:crypto.randomUUID(),rental_qr_token:crypto.randomUUID(),source_hold_id:payload.holdId});
            room.beds.find(b=>b.id===bedSlot).status='Occupied';
            if (payload.plannedEndDate) room.beds.find(b=>b.id===bedSlot).availableFrom=payload.plannedEndDate;
            if (payload.holdId) {
                const hold=visitationsList.find(h=>h.id===payload.holdId);
                if (hold) hold.status='Rented';
                const studentHold=studentHolds.find(h=>h.id===payload.holdId);
                if (studentHold) {
                    studentHold.status='Rented';
                    studentHold.statusUpdatedAt=new Date().toISOString();
                    saveStudentHolds();
                    refreshHoldBanner();
                }
            }
            updateDemoRoomOccupancy(id,roomName);
            syncDemoRentPayments();
            refreshListingViews();
        }
        pendingRentalHoldId=null;
        closeModal('modalTenantAssignment');
        switchAdminTab('payments');
        refreshDashboardStats();renderAnalytics();
        showToast(`Tenant assigned to ${roomName}. Monthly rent tracking has started.`, 'success');
    } catch (err) { showToast(`Tenant assignment failed: ${err.message}`, 'error'); }
    finally {submit.disabled=false;submit.textContent='Save Tenant & Start Rent Tracking';}
}
async function endTenantAssignment(tenancyId) {
    const tenant=tenantRecords.find(t=>t.id===tenancyId);
    if (!tenant || tenant.status!=='Active') return;
    if (!await homeboundConfirm({title: 'End tenancy?', message: `End ${tenant.tenant_name}'s tenancy in ${tenant.room_name}? This frees the room or bedspace and retains historical payment records.`, confirmLabel: 'End tenancy'})) return;
    try {
        if (HomeboundStore.configured) {
            const changed=await HomeboundStore.endTenancy(tenancyId);
            if (!changed) throw new Error('This tenancy was already closed.');
            await Promise.all([loadListings(),loadOwnerRentData()]);
        } else {
            tenant.status='Ended';tenant.end_date=currentPhilippineDate();
            const room = dormsData.find(d=>d.id===tenant.listing_id)?.rooms.find(r=>r.name===tenant.room_name);
            const bed = room?.beds?.find(b=>b.id===tenant.bed_slot);
            if (bed) {bed.status='Available';delete bed.availableFrom;}
            rentRecords=rentRecords.filter(r=>r.tenancy_id!==tenant.id ||
                r.paid_at || r.due_date<=tenant.end_date);
            updateDemoRoomOccupancy(tenant.listing_id,tenant.room_name);
            refreshListingViews();
        }
        // Ended status automatically places this record in Archive, including in demo mode.
        if (hbTenantRentOpenId === String(tenancyId)) closeTenantRentDetails();
        renderAdminTables();
        refreshDashboardStats();renderAnalytics();
        showToast('Tenancy ended and moved to Archive; room availability updated.', 'success');
    } catch (err) {showToast(`Could not end tenancy: ${err.message}`, 'error');}
}
async function loadOwnerRentData() {
    if (!HomeboundStore.configured) {
        syncDemoRentPayments();
        renderAdminTables();return;
    }
    if (!activeOwner || ownerRentLoadInProgress) return;
    ownerRentLoadInProgress=true;
    try {
        await HomeboundStore.syncRentPayments();
        const [tenancies,payments]=await Promise.all([
            HomeboundStore.listTenancies(),HomeboundStore.listRentPayments()
        ]);
        tenantRecords=tenancies;rentRecords=payments;
        renderAdminTables();
    } catch (err) {
        showToast(`Could not load tenant/payment records: ${err.message}`, 'error');
    } finally {ownerRentLoadInProgress=false;}
}


function switchAdminTab(tabName) {
    if (tabName !== 'payments' && hbTenantRentOpenId !== null) closeTenantRentDetails();
    if (expandedOwnerListingId !== null) closeOwnerRoomDetailsModal();
    const names = ['Overview','Visitations','Reservations','Payments','Listings','Chats','Analytics','Announcements'];
    const title = tabName.charAt(0).toUpperCase() + tabName.slice(1);
    if (!names.includes(title)) return;
    for (const name of names) {
        document.getElementById(`tabContent${name}`)?.classList.add('hidden');
        const btn = document.getElementById(`tabBtn${name}`);
        if (btn) {
            btn.classList.toggle('hb-owner-active', name === title);
            btn.setAttribute('aria-current', name === title ? 'page' : 'false');
        }
    }
    document.getElementById(`tabContent${title}`)?.classList.remove('hidden');
    document.getElementById('hbOwnerWorkspaceContent')?.classList.toggle('hidden', tabName === 'overview');
    if (tabName === 'overview') renderOwnerOverviewDetails();
    if (tabName === 'listings') {
        renderAdminListings();
        // Keep My Properties title and first card row below the sticky site header
        // when returning here from another dashboard tab or a scrolled page.
        requestAnimationFrame(() => {
            document.getElementById('tabContentListings')?.scrollIntoView({
                block: 'start', behavior: 'instant'
            });
        });
    }
    if (tabName === 'chats') loadOwnerInbox();
    if (tabName === 'visitations') loadOwnerHolds();
    if (tabName === 'payments' && HomeboundStore.configured && activeOwner) {
        HomeboundStore.activateDueReservations().catch(e=>console.warn('Activation check:',e.message)).finally(loadOwnerRentData);
    }
    if (tabName === 'analytics') requestAnimationFrame(() => {
        renderAnalytics();renderHomeboundForecast();
        setAnalyticsView('all');
        if(!window.Chart) loadHomeboundChartLibrary().then(loaded=>{
            const notice=document.getElementById('analyticsChartNotice');
            if(notice){notice.classList.toggle('hidden',loaded);}
            if(loaded){renderAnalytics();renderHomeboundForecast();setAnalyticsView('all');}
        });
    });
    if (tabName === 'announcements') loadTenantAnnouncements();
    if (tabName === 'reservations') loadAdvanceReservations();
}

// Hide zero notification counts across the owner sidebar; show the existing oval only for positive counts.
function hbSetOwnerSidebarCount(badgeId, countValue) {
    const badge = document.getElementById(badgeId);
    if (!badge) return;
    const count = Math.max(0, Math.trunc(Number(countValue) || 0));
    badge.textContent = String(count);
    badge.style.display = count > 0 ? '' : 'none';
    badge.classList.toggle('hidden', count === 0);
}

function renderAdminTables() {
    const holds = getOwnerHoldList();
    const table = document.getElementById('adminVisitationsTable');
    table.innerHTML = holds.length ? holds.map((v, i) => {
        const status = v.status || 'Pending Approval';
        const isPending = status === 'Pending Approval';
        return `<tr data-hb-hold-id="${escHtml(v.id || '')}" class="hover:bg-slate-50 transition">
          <td class="p-3"><strong class="block text-slate-900">${escHtml(v.studentName || v.student_name)}</strong>
            <span class="text-[10px] text-slate-500">${escHtml(v.studentEmail || v.student_email)}</span></td>
          <td class="p-3"><span class="font-semibold block">${escHtml(v.dormTitle || lookupPropertyName(v.listing_id))}</span>
            <span class="text-brand-700">${escHtml(v.roomName || v.room_name)}</span></td>
          <td class="p-3 whitespace-nowrap">${escHtml(v.visitDate || v.visit_date)}<br>${escHtml(v.visitSlot || formatVisitTime(v.visit_time || v.visitTime))}</td>
          <td class="p-3">${escHtml(v.studentPhone || v.student_phone)}</td>
            <td class="p-3 font-semibold">${escHtml(status)}</td>
          <td class="p-3 text-right">${isPending ? `<div class="inline-flex items-center justify-end gap-2 whitespace-nowrap">
                <button type="button" onclick="updateVisitStatus(${i}, 'Confirmed Visit')" class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 transition" title="Approve visitation request" aria-label="Approve visitation request for ${escHtml(v.studentName || v.student_name || 'student')}"><i class="fa-solid fa-check" aria-hidden="true"></i></button>
                <button type="button" onclick="updateVisitStatus(${i}, 'Declined')" class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-2 transition" title="Decline visitation request" aria-label="Decline visitation request for ${escHtml(v.studentName || v.student_name || 'student')}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                </div>`
            : status === 'Confirmed Visit' ? `<div class="inline-flex items-center justify-end gap-2 whitespace-nowrap">
                <button type="button" onclick="markVisitationCompleted(${i})" class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-600 text-white hover:bg-brand-700 focus:outline-none focus:ring-2 focus:ring-brand-500 focus:ring-offset-2 transition" title="Mark Visited — release this visitation time slot" aria-label="Mark Visited"><i class="fa-solid fa-calendar-check" aria-hidden="true"></i></button>
                <button type="button" onclick="openTenantAssignmentModal(${i})" class="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 transition" title="Assign Tenant / Rent" aria-label="Assign Tenant / Rent"><i class="fa-solid fa-user-plus" aria-hidden="true"></i></button>
                </div>`
            : status === 'Visited' ? '<span class="text-slate-600 text-[10px]">Visit completed</span>'
            : '<span class="text-slate-400 text-[10px]">Reviewed</span>'}</td>
        </tr>`;
    }).join('') : '<tr><td colspan="6" class="p-5 text-center text-slate-400">No visitation requests yet.</td></tr>';
    renderRentTracker();
    const overdueCount = getPaymentViewRecords().filter(p => p.status === 'Overdue').length;
    hbSetOwnerSidebarCount('badgeVisitCount', holds.filter(v => v.status === 'Pending Approval').length);
    hbSetOwnerSidebarCount('badgeOverdueCount', overdueCount);
    document.getElementById('statPendingVisits').textContent = holds.filter(v => v.status === 'Pending Approval').length;
    document.getElementById('statActiveHolds').textContent = holds.filter(v => v.status === 'Pending Approval' && (v.expires_at || v.timestamp) && new Date(v.expires_at || new Date(new Date(v.timestamp).getTime() + 86400000)) > new Date()).length;
    document.getElementById('statOverdueCount').textContent = overdueCount;
}

async function updateVisitStatus(idx, newStatus) {
    const hold = getOwnerHoldList()[idx];
    if (!hold || hold.status !== 'Pending Approval') return;
    try {
        if (HomeboundStore.configured) {
            const changed = await HomeboundStore.setHoldStatus(hold.id, newStatus);
            if (!changed) throw new Error('Request was already reviewed or cancelled.');
            await loadOwnerHolds();
        } else {
            hold.status = newStatus;
            const storedHold=studentHolds.find(h=>h.id===hold.id);
            if (storedHold) {
                storedHold.status=newStatus;
                storedHold.statusUpdatedAt=new Date().toISOString();
                saveStudentHolds();
                refreshHoldBanner();
            }
            const conv = demoConversations.find(c=>c.id===hold.conversationId);
            if (conv) {
                conv.messages.push({id:crypto.randomUUID(),sender:'system',
                    body:`Homebound update: Your visitation request for ${hold.roomName || hold.room_name} has been ${newStatus === 'Confirmed Visit' ? 'APPROVED' : 'DECLINED'} by the owner.`,
                    created_at:new Date().toISOString()});
                conv.updatedAt=new Date().toISOString();
                saveDemoConversations();
            }
            renderAdminTables();
            pollStudentInbox();
        }
        refreshDashboardStats();
        showToast(`Visitation marked as ${newStatus}.`, 'success');
    } catch (err) { showToast(`Could not update request: ${err.message}`, 'error'); }
}

// Completing a visit frees the confirmed one-hour slot without deleting visit history.
async function markVisitationCompleted(index) {
    const hold = getOwnerHoldList()[index];
    if (!hold || hold.status !== 'Confirmed Visit') return;
    try {
        if (HomeboundStore.configured) {
            const changed = await HomeboundStore.completeVisit(hold.id);
            if (!changed) throw new Error('The visit was already updated. Reload the visits list.');
            await loadOwnerHolds();
        } else {
            hold.status = 'Visited';
            const studentCopy = studentHolds.find(h => h.id === hold.id);
            if (studentCopy) {
                studentCopy.status = 'Visited';
                studentCopy.statusUpdatedAt = new Date().toISOString();
                saveStudentHolds();
                refreshHoldBanner();
            }
            const conv = demoConversations.find(c => c.id === hold.conversationId);
            if (conv) {
                conv.messages.push({id:crypto.randomUUID(), sender:'system',
                    body:`Homebound update: Your visit for ${hold.roomName || hold.room_name} is marked completed.`,
                    created_at:new Date().toISOString()});
                conv.updatedAt=new Date().toISOString();
                saveDemoConversations();
            }
            renderAdminTables();
        }
        showToast('Visit marked completed. The time slot is available for new visits.', 'success');
        if (typeof refreshVisitSlotAvailability === 'function') void refreshVisitSlotAvailability();
    } catch (err) {
        showToast(`Could not complete visit: ${err.message}`, 'error');
    }
}

async function togglePaymentStatus(idx) {
    const item = getPaymentViewRecords()[idx];
    if (!item) return;
    const shouldMarkPaid = item.status !== 'Paid';
    const action = shouldMarkPaid ? 'mark this month as paid' : 'change this month back to unpaid';
    if (!await homeboundConfirm({title: 'Update payment status?', message: `Confirm you want to ${action} for ${item.tenantName}, due ${item.dueDate}?`, confirmLabel: shouldMarkPaid ? 'Mark as paid' : 'Mark as unpaid', tone: 'warning'})) return;
    try {
        if (HomeboundStore.configured) {
            const ok = await HomeboundStore.setRentPaid(item.id, shouldMarkPaid);
            if (!ok) throw new Error('The selected payment could not be updated.');
            await loadOwnerRentData();
        } else {
            const record = rentRecords.find(r => r.id === item.id);
            if (record) record.paid_at = shouldMarkPaid ? new Date().toISOString() : null;
            renderAdminTables(); refreshDashboardStats();
        }
        showToast(shouldMarkPaid ? 'Payment marked paid.' : 'Payment marked unpaid.', 'success');
    } catch (err) { showToast(`Payment update failed: ${err.message}`, 'error'); }
}
function previewRentReminder(idx) {
    const item = getPaymentViewRecords()[idx];
    if (!item) return;
    sendSMSPaymentReminder(item.tenantName,item.phone,formatPeso(item.amount),item.dueDate);
}

// Simulated SMS Payment Dispatcher
function sendSMSPaymentReminder(tenant, phone, amount, due) {
    const smsMessage = `[Homebound Payment Notice] Hi ${tenant}, this is a gentle reminder that your rental balance of ${amount} for unit is due on ${due}. Please settle directly with your dorm owner. Thank you!`;
    
    showToast(`SMS preview (not sent) for ${phone}: "${smsMessage}"`, 'info');
}

/* Owner My Properties: room-management preview, modeled on the student room viewer.
   This is a SEPARATE dialog: the student preview remains untouched. */
let hbOwnerRoomModalRoomIndex = 0;
let hbOwnerRoomModalFocusReturn = null;
// Only set for forms opened by the My Properties room-management popup.
// It remembers the exact property and selected room so Back restores context.
let hbOwnerManagementReturn = null;
// Restores the same property and room after opening the owner date calendar.
let hbOwnerCalendarReturn = null;

function hbCalBackToRoomManagement() {
    const previous = hbOwnerCalendarReturn;
    if (!previous) return;
    closeModal('hbCalendarOwnerModal');
    const listingIndex = dormsData.findIndex(d => String(d.id) === String(previous.listingId));
    if (listingIndex < 0 || (HomeboundStore.configured &&
        String(dormsData[listingIndex].ownerId) !== String(activeOwner?.id))) {
        showToast('This property is no longer available.', 'error');
        return;
    }
    openOwnerRoomDetailsModal(listingIndex);
    const rooms = dormsData[listingIndex].rooms || [];
    const matched = rooms.findIndex(r => r.name === previous.roomName);
    hbOwnerRoomModalRoomIndex = matched >= 0 ? matched :
        Math.max(0, Math.min(previous.roomIndex, rooms.length - 1));
    renderOwnerRoomDetailsModal();
    const scroller = document.getElementById('hbOwnerRoomModalScroller');
    if (scroller) scroller.scrollTop = previous.scrollTop || 0;
}


function syncOwnerManagementBackButtons() {
    const dialogs = [
        {modal: 'modalTenantAssignment', exitLabel: 'Close assignment form'},
        {modal: 'modalListingEditor', exitLabel: 'Close editor'}
    ];
    dialogs.forEach(({modal, exitLabel}) => {
        const dialog = document.getElementById(modal);
        if (!dialog) return;
        const exit = dialog.querySelector(`button[aria-label="${exitLabel}"]`);
        if (!exit) return;
        let back = dialog.querySelector('[data-hb-owner-back]');
        if (!back) {
            // Back belongs beside the header's X/Exit icon, never beside Cancel.
            const actions = document.createElement('div');
            actions.className = 'flex items-center gap-3 shrink-0';
            exit.before(actions);
            back = document.createElement('button');
            back.type = 'button';
            back.dataset.hbOwnerBack = modal;
            back.className = exit.className; // Exactly match the existing exit icon styling.
            back.setAttribute('aria-label', 'Back to room management');
            back.title = 'Back to room management';
            back.innerHTML = '<i class="fa-solid fa-arrow-left" aria-hidden="true"></i>';
            back.addEventListener('click', () => backToOwnerRoomManagement(modal));
            actions.append(back, exit);
        }
        const isReturning = hbOwnerManagementReturn?.modal === modal;
        back.hidden = !isReturning;
        back.style.display = isReturning ? '' : 'none';
    });
}

function backToOwnerRoomManagement(modalId) {
    const previous = hbOwnerManagementReturn;
    if (!previous || previous.modal !== modalId) return;
    // Back is navigation only: do not save tenant or listing-editor changes.
    closeModal(modalId);
    const index = dormsData.findIndex(d => String(d.id) === String(previous.listingId));
    if (index < 0 || (HomeboundStore.configured && dormsData[index].ownerId !== activeOwner?.id)) {
        showToast('This property is no longer available.', 'error');
        return;
    }
    openOwnerRoomDetailsModal(index);
    const rooms = dormsData[index].rooms || [];
    const matchingRoom = rooms.findIndex(room => room.name === previous.roomName);
    hbOwnerRoomModalRoomIndex = matchingRoom >= 0 ? matchingRoom :
        Math.max(0, Math.min(previous.roomIndex, rooms.length - 1));
    renderOwnerRoomDetailsModal();
    const scroller = document.getElementById('hbOwnerRoomModalScroller');
    if (scroller) scroller.scrollTop = previous.scrollTop;
    const card = [...document.querySelectorAll('[data-hb-listing-id]')]
        .find(el => el.dataset.hbListingId === String(previous.listingId));
    const trigger = card?.querySelector('.hb-owner-card-details-icon');
    if (trigger) hbOwnerRoomModalFocusReturn = trigger;
}

function ensureOwnerRoomDetailsModal() {
    let modal = document.getElementById('hbOwnerRoomDetailsModal');
    if (modal) return modal;
    modal = document.createElement('div');
    modal.id = 'hbOwnerRoomDetailsModal';
    modal.className = 'hb-owner-room-modal';
    modal.hidden = true;
    modal.innerHTML = `
        <div class="hb-owner-room-modal-backdrop" data-owner-room-close></div>
        <section class="hb-owner-room-dialog" role="dialog" aria-modal="true"
                 aria-labelledby="hbOwnerRoomModalTitle" tabindex="-1">
            <header class="hb-owner-room-modal-header">
                <div class="hb-owner-room-heading">
                    <h2 id="hbOwnerRoomModalTitle"></h2>
                    <p id="hbOwnerRoomModalSubtitle"></p>
                </div>
                <button type="button" class="hb-owner-room-close" data-owner-room-close
                        aria-label="Close room details"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </header>
            <div class="hb-owner-room-modal-scroller" id="hbOwnerRoomModalScroller">
                <div id="hbOwnerRoomModalContents"></div>
            </div>
            <footer id="hbOwnerRoomModalFooter" class="hb-owner-room-modal-footer"></footer>
        </section>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', event => {
        if (event.target.closest('[data-owner-room-close]')) closeOwnerRoomDetailsModal();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || modal.hidden) return;
        event.preventDefault();
        closeOwnerRoomDetailsModal();
    });
    return modal;
}

function openOwnerRoomDetailsModal(dormIndex) {
    const listing = dormsData[dormIndex];
    if (!listing || (HomeboundStore.configured && listing.ownerId !== activeOwner?.id)) return;
    const modal = ensureOwnerRoomDetailsModal();
    hbOwnerRoomModalFocusReturn = document.activeElement;
    expandedOwnerListingId = listing.id;
    hbOwnerRoomModalRoomIndex = 0;
    renderOwnerRoomDetailsModal();
    modal.hidden = false;
    document.body.classList.add('hb-owner-room-modal-open');
    modal.querySelector('.hb-owner-room-dialog')?.focus();
}

// Existing entry point retained for any legacy calls elsewhere in the project.
function toggleOwnerListingDetails(dormIndex) {
    openOwnerRoomDetailsModal(dormIndex);
}

function closeOwnerRoomDetailsModal() {
    const modal = document.getElementById('hbOwnerRoomDetailsModal');
    if (modal) modal.hidden = true;
    document.body.classList.remove('hb-owner-room-modal-open');
    expandedOwnerListingId = null;
    if (hbOwnerRoomModalFocusReturn?.isConnected &&
        typeof hbOwnerRoomModalFocusReturn.focus === 'function') {
        hbOwnerRoomModalFocusReturn.focus({preventScroll:true});
    }
    hbOwnerRoomModalFocusReturn = null;
}

function selectOwnerRoomModalRoom(index) {
    const listing = getOwnerListings().find(d => d.id === expandedOwnerListingId);
    if (!listing || !Number.isInteger(index) || index < 0 || index >= listing.rooms.length) return;
    hbOwnerRoomModalRoomIndex = index;
    renderOwnerRoomDetailsModal();
    const scroller = document.getElementById('hbOwnerRoomModalScroller');
    if (scroller) scroller.scrollTop = 0;
}

function renderOwnerRoomDetailsModal() {
    const modal = document.getElementById('hbOwnerRoomDetailsModal');
    if (!modal || !expandedOwnerListingId) return;
    const listing = getOwnerListings().find(d => d.id === expandedOwnerListingId);
    if (!listing) { closeOwnerRoomDetailsModal(); return; }
    const scroller = document.getElementById('hbOwnerRoomModalScroller');
    const previousScrollTop = scroller?.scrollTop || 0;
    const listingIndex = dormsData.findIndex(d => d.id === listing.id);
    const allBeds = listing.rooms.flatMap(room => displayBedSlots(room));
    const occupiedCount = allBeds.filter(bed => bed.status === 'Occupied').length;
    const availableCount = allBeds.filter(bed => bed.status === 'Available').length;
    const availability = listing.rooms.some(room => isRoomAvailable(room.status));
    const roomCount = listing.rooms.length;

    modal.querySelector('#hbOwnerRoomModalTitle').textContent = listing.title || 'Property details';
    modal.querySelector('#hbOwnerRoomModalSubtitle').textContent = [
        listing.locationZone, listing.ownerName ? `Owner: ${listing.ownerName}` : '',
        listing.ownerPhone ? `Contact: ${listing.ownerPhone}` : ''
    ].filter(Boolean).join('  ·  ');

    hbOwnerRoomModalRoomIndex = Math.max(0, Math.min(hbOwnerRoomModalRoomIndex, roomCount - 1));
    const room = listing.rooms[hbOwnerRoomModalRoomIndex];
    const slots = room ? displayBedSlots(room) : [];
    const free = slots.filter(b => b.status === 'Available').length;

    const selector = listing.rooms.map((item, i) => {
        const itemBeds = displayBedSlots(item);
        const itemFree = itemBeds.filter(b => b.status === 'Available').length;
        return `<button type="button" onclick="selectOwnerRoomModalRoom(${i})"
            class="hb-owner-room-tab ${i === hbOwnerRoomModalRoomIndex ? 'is-selected' : ''}"
            aria-current="${i === hbOwnerRoomModalRoomIndex ? 'true' : 'false'}">
            <span>${escHtml(item.name)}</span>
            <small>${itemFree} / ${itemBeds.length} beds available</small>
        </button>`;
    }).join('');

    const beds = room ? `<section class="hb-owner-room-beds" aria-label="Manage ${escHtml(room.name)}">
        <div class="hb-owner-room-management-heading">
            <div><span class="hb-owner-room-eyebrow">Selected room</span><h3>${escHtml(room.name)}</h3></div>
            <span class="hb-owner-room-availability-count">${free} / ${slots.length} beds available</span>
        </div>
        <div class="hb-owner-room-section-title"><h4>Manage Bed Availability</h4></div>
        <p>Change vacant bed availability below. Occupied and reserved beds remain protected.</p>
        <div class="hb-owner-room-beds-grid">${slots.length ? slots.map(bed => {
            const locked = bed.status === 'Occupied' || Boolean(bed.reservedFor);
            const label = bed.reservedFor ? `Reserved ${bed.reservedFor}` : bed.status;
            const style = bed.status === 'Occupied' ? 'is-occupied' : bed.reservedFor ? 'is-reserved' :
                bed.status === 'Available' ? 'is-available' : 'is-unavailable';
            return `<button type="button" class="hb-owner-room-bed ${style}"
                ${locked ? 'disabled title="Occupied or reserved bed"' : ''}
                onclick="toggleBedAvailability(${bedActionParams(listing.id, room.name, bed.id)})"
                aria-pressed="${bed.status === 'Unavailable'}">
                ${escHtml(bed.id.replace('bed-', 'Bed '))}: ${escHtml(label)}</button>`;
        }).join('') : '<span>No bed slots have been configured.</span>'}</div>
        <div class="hb-owner-room-calendar-section">
            <div class="hb-owner-room-calendar-section-heading">DATE SCHEDULING</div>
            <button type="button" class="hb-owner-room-calendar-button"
                onclick="openOwnerRoomModalCalendar()"
                aria-label="Open availability calendar to view, block or reopen dates for this room">
                <span class="hb-owner-room-calendar-icon"><i class="fa-regular fa-calendar-days" aria-hidden="true"></i></span>
                <span class="hb-owner-room-calendar-copy">
                    <strong>Open availability calendar</strong>
                    <small>View, block or reopen dates for each bed</small>
                </span>
                <i class="fa-solid fa-arrow-right hb-owner-room-calendar-arrow" aria-hidden="true"></i>
            </button>
        </div>
    </section>` : '';

    modal.querySelector('#hbOwnerRoomModalContents').innerHTML = `
        <div class="hb-owner-room-property-overview">
            <div><span class="hb-owner-room-eyebrow">Property availability</span>
                <strong>${availableCount} / ${allBeds.length} beds available · ${occupiedCount} occupied</strong>
                <small>${roomCount} ${roomCount === 1 ? 'room' : 'rooms'} · ${escHtml(listing.priceRangeStr || '')}</small></div>
            <button type="button" class="hb-owner-room-property-availability ${availability ? 'is-available' : 'is-full'}"
                onclick="toggleDormAvailability(${listingIndex})">${availability ? 'Available' : 'Full / Occupied'}</button>
        </div>
        <div class="hb-owner-room-picker-label">Choose a room to manage</div>
        <nav class="hb-owner-room-selector" aria-label="Property rooms">${selector || '<p>No rooms added to this property.</p>'}</nav>
        ${beds}`;

    modal.querySelector('#hbOwnerRoomModalFooter').innerHTML = `
        <span class="hb-owner-room-footer-label">Landlord management</span>
        <div class="hb-owner-room-actions">
            <button type="button" class="hb-owner-room-btn is-neutral" data-owner-room-close>Close</button>
            <button type="button" class="hb-owner-room-btn is-assign" onclick="ownerRoomModalAction('assign')">
                <i class="fa-solid fa-user-plus" aria-hidden="true"></i> Assign Tenant</button>
            <button type="button" class="hb-owner-room-btn is-edit" onclick="ownerRoomModalAction('edit')">
                <i class="fa-solid fa-pen" aria-hidden="true"></i> Edit Property & Rooms</button>
            <button type="button" class="hb-owner-room-btn is-delete" onclick="ownerRoomModalAction('delete')">
                <i class="fa-solid fa-trash-can" aria-hidden="true"></i> Delete</button>
        </div>`;
    if (scroller) scroller.scrollTop = previousScrollTop;
}

function openOwnerRoomModalCalendar() {
    const listing = getOwnerListings().find(d => d.id === expandedOwnerListingId);
    const room = listing?.rooms[hbOwnerRoomModalRoomIndex];
    if (!listing || !room) return;
    hbOwnerCalendarReturn = {
        listingId: listing.id, roomName: room.name,
        roomIndex: hbOwnerRoomModalRoomIndex,
        scrollTop: document.getElementById('hbOwnerRoomModalScroller')?.scrollTop || 0
    };
    closeOwnerRoomDetailsModal();
    if (typeof hbCalOpenOwner === 'function') hbCalOpenOwner(listing.id, room.name);
    else {
        hbOwnerCalendarReturn = null;
        showToast('Availability calendar could not be opened.', 'error');
    }
}

function ownerRoomModalAction(action) {
    const listing = getOwnerListings().find(d => d.id === expandedOwnerListingId);
    if (!listing) return;
    const preferredRoom = listing.rooms[hbOwnerRoomModalRoomIndex]?.name;
    const listingId = listing.id;
    if (action === 'delete') {
        // deleteListing asks for confirmation before closing the management popup.
        void deleteListing(listingId);
        return;
    }
    const returnContext = {
        modal: action === 'assign' ? 'modalTenantAssignment' : 'modalListingEditor',
        listingId,
        roomName: preferredRoom,
        roomIndex: hbOwnerRoomModalRoomIndex,
        scrollTop: document.getElementById('hbOwnerRoomModalScroller')?.scrollTop || 0
    };
    closeOwnerRoomDetailsModal();
    if (action === 'assign') {
        openTenantAssignmentModal(null, listingId);
        const roomSelect = document.getElementById('tenantRoom');
        if (roomSelect && preferredRoom && Array.from(roomSelect.options).some(o => o.value === preferredRoom)) {
            roomSelect.value = preferredRoom;
            updateTenantRoomRate();
        }
        if (!document.getElementById('modalTenantAssignment')?.classList.contains('hidden')) {
            hbOwnerManagementReturn = returnContext;
        }
    } else if (action === 'edit') {
        openEditListingModal(listingId);
        if (!document.getElementById('modalListingEditor')?.classList.contains('hidden')) {
            hbOwnerManagementReturn = returnContext;
        }
    }
    syncOwnerManagementBackButtons();
}

function renderAdminListings() {
    const container = document.getElementById('adminListingsContainer');
    if (!container) return;
    const mine = HomeboundStore.configured
        ? dormsData.filter(d => d.ownerId === activeOwner?.id)
        : dormsData;
    if (!mine.length) {
        if (expandedOwnerListingId !== null) closeOwnerRoomDetailsModal();
        container.innerHTML = '<p class="text-xs text-slate-500 col-span-full py-6">No listings yet. Use "Add Property" to create your first property.</p>';
        return;
    }
    // Keep the selected room-management dialog in sync with realtime changes.
    // A removed property cannot remain selected.
    if (expandedOwnerListingId !== null && !mine.some(d => d.id === expandedOwnerListingId)) {
        closeOwnerRoomDetailsModal();
    }
    container.innerHTML = mine.map((d, position) => {
        // Preserve original function index-based toggle signature; index comes from master list.
        const index = dormsData.findIndex(item => item.id === d.id);
        const beds = d.rooms.flatMap(r => displayBedSlots(r));
        const totalBeds = beds.length;
        const availableBeds = beds.filter(b => b.status === 'Available').length;
        const hasAvailable = d.rooms.some(r => isRoomAvailable(r.status));
        return `
        <article data-hb-listing-id="${escHtml(d.id)}" data-hb-property-order="${position}" data-hb-property-search="${escHtml([d.title, d.locationZone, d.type, d.ownerName, d.distance].filter(Boolean).join(' ').toLocaleLowerCase())}" class="hb-owner-student-card bg-white rounded-2xl overflow-hidden border border-slate-200/80 shadow-sm hover:shadow-md transition group flex flex-col">
            <!-- Property image, type, availability, and updated time: same card anatomy as the student portal. -->
            <div class="relative h-48 overflow-hidden bg-slate-100">
                <img src="${safeImageUrl(d.mainImage)}" alt="${escHtml(d.title)}" loading="lazy"
                    class="w-full h-full object-cover group-hover:scale-105 transition duration-300">
                <div class="absolute top-3 left-3 flex flex-col items-start space-y-1">
                    <span class="inline-flex w-fit max-w-full self-start whitespace-nowrap bg-slate-900/80 backdrop-blur-md text-white text-[10px] font-bold px-2.5 py-1 rounded-lg">
                        ${escHtml(d.type)}
                    </span>
                    <span class="inline-flex w-fit max-w-full self-start whitespace-nowrap ${hasAvailable ? 'bg-brand-600/90' : 'bg-rose-600/90'} text-white text-[10px] font-bold px-2.5 py-1 rounded-lg shadow-sm">
                        ${escHtml(hasAvailable ? 'Available' : 'Fully Occupied')}
                    </span>
                </div>
                <div class="absolute bottom-2 right-2 bg-slate-900/70 text-white text-[10px] px-2 py-0.5 rounded backdrop-blur-sm">
                    <i class="fa-solid fa-clock mr-1" aria-hidden="true"></i>${escHtml(d.lastUpdated)}
                </div>
            </div>

            <!-- Retain property information; follow the student card's content hierarchy. -->
            <div class="p-5 flex-1 flex flex-col justify-between space-y-4">
                <div class="space-y-2">
                    <div class="flex items-center text-xs text-brand-700 font-bold">
                        <i class="fa-solid fa-location-dot mr-1" aria-hidden="true"></i>
                        <span>${escHtml(d.locationZone)} • <span class="text-slate-500 font-normal">${escHtml(d.distance)}</span></span>
                    </div>
                    <h4 class="font-bold text-slate-900 text-base leading-snug">
                        <button type="button" onclick="openOwnerRoomDetailsModal(${index})" aria-haspopup="dialog"
                            class="text-left hover:text-brand-600 focus-visible:rounded-sm">${escHtml(d.title)}</button>
                    </h4>
                    <div class="text-xs text-slate-500 line-clamp-1">
                        Owner: <strong class="text-slate-700">${escHtml(d.ownerName)}</strong>
                    </div>
                    <p class="text-[11px] text-slate-500">
                        ${d.rooms.length} ${d.rooms.length===1?'room':'rooms'}
                        <span class="mx-1">·</span>${availableBeds} / ${totalBeds} beds available
                    </p>
                </div>
                <div class="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <span class="text-[10px] uppercase font-bold text-slate-400 block tracking-wider">Price Range</span>
                        <span class="text-base font-extrabold text-slate-900">${escHtml(d.priceRangeStr)}</span>
                    </div>
                    <button type="button" onclick="openOwnerRoomDetailsModal(${index})" aria-haspopup="dialog"
                        aria-label="Manage ${escHtml(d.title)} rooms" title="Manage rooms"
                        class="hb-owner-card-details-icon bg-brand-600 hover:bg-brand-700 text-white rounded-xl transition shadow-md shadow-brand-600/20">
                        <i class="fa-solid fa-eye" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
        </article>`;
    }).join('');
    filterOwnerPropertyCards();
    if (expandedOwnerListingId !== null) renderOwnerRoomDetailsModal();
}

/**
 * Owner-only three-column property grid with stable listing-card nodes.
 * Room management opens in a separate modal, so no card or row shifts.
 * Filtering and resizing never mutate the underlying property information.
 */
function filterOwnerPropertyCards() {
    const input = document.getElementById('hbOwnerPropertySearch');
    const container = document.getElementById('adminListingsContainer');
    const status = document.getElementById('hbOwnerPropertySearchStatus');
    if (!container) return;

    const term = String(input?.value || '').trim().toLocaleLowerCase();
    const cards = Array.from(container.querySelectorAll('.hb-owner-student-card'))
        .sort((a, b) => Number(a.dataset.hbPropertyOrder) - Number(b.dataset.hbPropertyOrder));
    if (!cards.length) return;

    // Responsive columns depend on the actual workspace width, not the full
    // browser width (the owner sidebar takes part of the latter).
    const width = container.getBoundingClientRect().width || window.innerWidth;
    const columnCount = width >= 860 ? 3 : width >= 555 ? 2 : 1;
    container.style.gridTemplateColumns = `repeat(${columnCount}, minmax(0, 1fr))`;
    const columns = Array.from({ length: columnCount }, (_, i) => {
        const col = document.createElement('div');
        col.className = 'hb-owner-property-column';
        col.dataset.hbPropertyColumn = String(i + 1);
        return col;
    });

    let matching = 0;
    for (const card of cards) {
        const matches = !term || (card.dataset.hbPropertySearch || '').includes(term);
        card.hidden = !matches;
        // Move DOM nodes rather than cloning: IDs, button callbacks, and
        // content are preserved, including currently expanded details.
        columns[(matches ? matching++ : 0) % columnCount].append(card);
    }
    container.replaceChildren(...columns);

    if (status) {
        status.hidden = !term;
        status.textContent = !term ? '' : matching
            ? `Showing ${matching} of ${cards.length} properties.`
            : 'No properties match your search.';
    }
}

// Respond to workspace resizing without refreshing property data or state.
let hbOwnerPropertiesResizeQueued = false;
window.addEventListener('resize', () => {
    if (hbOwnerPropertiesResizeQueued) return;
    hbOwnerPropertiesResizeQueued = true;
    requestAnimationFrame(() => {
        hbOwnerPropertiesResizeQueued = false;
        const panel = document.getElementById('tabContentListings');
        if (panel && !panel.classList.contains('hidden')) filterOwnerPropertyCards();
    });
}, { passive: true });

async function toggleBedAvailability(listingId, roomName, bedSlot) {
    const listing = getOwnerListings().find(d=>d.id===listingId);
    const room = listing?.rooms.find(r=>r.name===roomName);
    const bed = displayBedSlots(room).find(b=>b.id===bedSlot);
    if (!bed || bed.status==='Occupied' || bed.reservedFor) {
        showToast('Occupied beds can only be reopened by ending the tenancy.', 'error'); return;
    }
    const available = bed.status !== 'Available';
    try {
        if (HomeboundStore.configured) {
            await HomeboundStore.setBedAvailable(listingId,roomName,bedSlot,available);
            await loadListings();
        } else {
            bed.status=available?'Available':'Unavailable';
            syncBedCountStatus(room);
            refreshListingViews();
        }
        showToast(`${bedSlot.replace('bed-','Bed ')} ${available?'is available':'has been blocked'}.`, 'success');
    } catch(err) { showToast(`Bed availability not updated: ${err.message}`, 'error'); }
}

async function toggleDormAvailability(dormIndex) {
    const current = dormsData[dormIndex];
    if (!current) return;
    if (HomeboundStore.configured && current.ownerId !== activeOwner?.id) {
        showToast('You can only update your own listings.', 'error'); return;
    }
    if (tenantRecords.some(t => t.listing_id === current.id && t.status === 'Active')) {
        showToast('This property has active tenants. Change vacant rooms individually, or end a tenancy to reopen its room.', 'error');
        return;
    }
    const next = JSON.parse(JSON.stringify(current));
    const hasAvailable = next.rooms.some(r => isRoomAvailable(r.status));
    next.rooms.forEach(r => {
        r.beds=displayBedSlots(r).map(b => ({...b,status:hasAvailable?'Unavailable':'Available'}));
        syncBedCountStatus(r);
    });
    next.lastUpdated = 'Updated just now';
    try {
        const saved = HomeboundStore.configured ? await HomeboundStore.update(next) : next;
        dormsData[dormIndex] = saved;
        refreshListingViews();
        showToast('Listing availability updated successfully!', 'success');
    } catch (err) {
        showToast(`Availability update not saved: ${err.message}`, 'error');
    }
}

// Refresh occupied/available states in an open editor when Supabase reports
// a changed listing. Preserve unsaved names, prices, and notes.
function reconcileOpenListingEditor() {
    if (!editingListingId || document.getElementById('modalListingEditor').classList.contains('hidden')) return;
    const latest=dormsData.find(d=>d.id===editingListingId);
    if (!latest) return;
    document.querySelectorAll('.listing-room-form').forEach(el=>{
        const room=latest.rooms.find(r=>r.name===el.dataset.originalRoomName);
        if (!room) return;
        const serverBeds=displayBedSlots(room);
        if (serverBeds.length !== el.bedSlots.length) return;
        let changed=false;
        for (let i=0;i<serverBeds.length;i++) {
            if (el.bedSlots[i].status!==serverBeds[i].status) {
                el.bedSlots[i].status=serverBeds[i].status;changed=true;
            }
        }
        if (changed) renderRoomEditorBedSlots(Number(el.id.replace('editorRoom-','')));
    });
}

function openNewListingModal() {
    // New/Edit editor starts fresh; ownerRoomModalAction sets Back only after it opens.
    hbOwnerManagementReturn = null;
    syncOwnerManagementBackButtons();
    if (HomeboundStore.configured && !activeOwner) {
        showToast('Log in as a landlord to add a property.', 'error'); return;
    }
    editingListingId = null;
    document.getElementById('listingEditorForm').reset();
    document.getElementById('listingRoomEditor').innerHTML = '';
    roomEditorSerial = 0;
    document.getElementById('listingEditorTitle').textContent = 'Add New Property Listing';
    document.getElementById('listingOwner').value = activeOwner?.name || '';
    setZoneImages('listingMainDrop', [], true);
    clearListingPin();
    addListingRoom();
    document.getElementById('modalListingEditor').classList.remove('hidden');
    initializeListingPinMap();
}

function openEditListingModal(id) {
    const d = dormsData.find(item => item.id === id);
    if (!d || (HomeboundStore.configured && d.ownerId !== activeOwner?.id)) {
        showToast('This listing is not available for editing.', 'error'); return;
    }
    openNewListingModal();
    editingListingId = id;
    document.getElementById('listingEditorTitle').textContent = 'Edit Property & Room Details';
    const fields = { listingTitle: d.title, listingType: d.type,
        listingLocation: d.locationZone, listingDistance: d.distance,
        listingOwner: d.ownerName, listingPhone: d.ownerPhone, listingNote: d.note };
    for (const [id,value] of Object.entries(fields)) document.getElementById(id).value = value ?? '';
    setZoneImages('listingMainDrop', d.mainImage ? [d.mainImage] : [], true);
    if (Number.isFinite(d.lat) && Number.isFinite(d.lng)) {
        setListingPin(d.lat,d.lng);
        initializeListingPinMap();
    }
    document.getElementById('listingRoomEditor').innerHTML = '';
    roomEditorSerial = 0;
    d.rooms.forEach(room => addListingRoom(room));
}

function addListingRoom(room = {}) {
    const index = ++roomEditorSerial;
    const container = document.getElementById('listingRoomEditor');
    const el = document.createElement('div');
    el.id = `editorRoom-${index}`;
    el.dataset.roomStatus = room.status || 'Available';
    el.dataset.originalRoomName = room.name || '';
    el.className = 'listing-room-form bg-slate-50 p-4 rounded-xl border border-slate-200 space-y-3';
    const oldAmenities = Array.isArray(room.amenities) ? room.amenities : [];
    const customAmenities = oldAmenities.filter(a => !ROOM_AMENITIES.includes(a));
    el.bedSlots = displayBedSlots(room).map(b=>({...b}));
    el.innerHTML = `<div class="flex items-center justify-between">
        <strong class="text-slate-800">Room / Unit ${index}</strong>
        <button type="button" onclick="removeListingRoom(${index})" class="text-rose-700 font-semibold">Remove room</button>
      </div>
      <div class="grid sm:grid-cols-2 gap-3">
        <label class="font-semibold">Room Name <span class="required-mark">*</span><input class="input-editor room-name" required value="${escHtml(room.name || '')}" placeholder="Room 101 - Twin Sharing"></label>
        <label class="font-semibold">Monthly Price (PHP) <span class="required-mark">*</span><input class="input-editor room-price price-no-spinner" type="number" min="0" step="1" required value="${Number(room.price || 0)}"></label>
        <label class="font-semibold">Total Bed Capacity <span class="required-mark">*</span><input class="input-editor room-capacity price-no-spinner" type="number" min="1" max="100" step="1" required value="${el.bedSlots.length}" oninput="regenerateRoomBedSlots(${index},this)"></label>
        <label class="font-semibold sm:col-span-2">Additional Notes (optional)<textarea class="input-editor room-note" maxlength="600" rows="2" placeholder="Bathroom details, house rules, allowed occupants...">${escHtml(room.note || '')}</textarea></label>
      </div>
      <div><strong class="block font-semibold mb-2">Individual Bed Slots</strong>
         <p class="text-[11px] text-slate-500 mb-2">Each bed is separate. Available/Blocked can be changed; occupied beds are locked to their tenants.</p>
         <div id="editorRoomBeds-${index}" class="flex flex-wrap gap-2"></div>
      </div>
      <div><strong class="block font-semibold mb-2">Room Amenities</strong>
        <div class="room-amenity-list grid grid-cols-2 sm:grid-cols-3 gap-2">${ROOM_AMENITIES.map(a => `<label class="flex items-center gap-2 text-xs"><input type="checkbox" class="room-amenity-checkbox accent-green-600" value="${escHtml(a)}" ${oldAmenities.includes(a) ? 'checked' : ''}><span>${escHtml(a)}</span></label>`).join('')}</div>
        <div id="customAmenities-${index}" class="custom-amenities flex flex-wrap gap-2 mt-2">${customAmenities.map(a => customAmenityTag(a)).join('')}</div>
        <div class="flex gap-2 mt-2"><input id="customAmenityInput-${index}" class="input-editor !mt-0" placeholder="Add a custom amenity"><button type="button" onclick="addCustomAmenity(${index})" class="bg-slate-200 px-3 rounded-lg font-semibold shrink-0">Add</button></div>
      </div>
      <div><strong class="block font-semibold mb-2">Room Images</strong>
        <div id="roomDrop-${index}" class="image-dropzone" ondragover="event.preventDefault()" ondrop="handleImageDrop(event,'roomDrop-${index}')">
          <i class="fa-solid fa-images text-xl text-brand-600"></i>
          <p>Drag images here or select images (up to 5)</p>
          <input type="file" class="image-file-input mt-2" multiple accept="image/jpeg,image/png,image/webp" onchange="handleImageSelection(event,'roomDrop-${index}')">
          <div class="image-previews mt-2 flex flex-wrap gap-2"></div>
        </div>
      </div>`;
    container.appendChild(el);
    setZoneImages(`roomDrop-${index}`, room.images || [], false);
    renderRoomEditorBedSlots(index);
}
function renderRoomEditorBedSlots(index) {
    const el=document.getElementById(`editorRoom-${index}`);
    const list=document.getElementById(`editorRoomBeds-${index}`);
    if (!el || !list) return;
    list.innerHTML=el.bedSlots.map((b,i)=>`<button type="button" ${b.status==='Occupied'||b.reservedFor?'disabled title="Bed occupied or reserved"':''}
      onclick="toggleRoomEditorBed(${index},${i})"
      class="px-3 py-2 rounded-lg border text-[11px] font-semibold ${b.status==='Occupied'?'bg-slate-200 border-slate-300 text-slate-600 cursor-not-allowed':b.status==='Available'?'bg-brand-50 border-brand-200 text-brand-800':'bg-amber-50 border-amber-200 text-amber-900'}">
      Bed ${i+1}: ${escHtml(b.reservedFor ? `Reserved ${b.reservedFor}` : b.status)}</button>`).join('');
}
function toggleRoomEditorBed(index,slotIndex) {
    const el=document.getElementById(`editorRoom-${index}`);
    const bed=el?.bedSlots?.[slotIndex];
    if (!bed || bed.status==='Occupied' || bed.reservedFor) return;
    bed.status=bed.status==='Available'?'Unavailable':'Available';
    renderRoomEditorBedSlots(index);
}
function regenerateRoomBedSlots(index,input) {
    const el=document.getElementById(`editorRoom-${index}`);
    const total=Number(input.value);
    if (!Number.isInteger(total) || total<1 || total>100) return;
    if (el.bedSlots.slice(total).some(b=>b.status==='Occupied')) {
        showToast('End active tenancies before reducing the capacity below an occupied bed.', 'error');
        input.value=el.bedSlots.length;return;
    }
    el.bedSlots=Array.from({length:total},(_,i)=>el.bedSlots[i] || {id:`bed-${i+1}`,status:'Available'});
    renderRoomEditorBedSlots(index);
}

async function removeListingRoom(index) {
    if (document.querySelectorAll('.listing-room-form').length <= 1) {
        showToast('Each property must have at least one room.', 'error'); return;
    }
    const roomElement = document.getElementById(`editorRoom-${index}`);
    if (!roomElement) return;
    const roomName = roomElement.querySelector('.room-name')?.value.trim() || `Room ${index}`;
    if (!await homeboundConfirm({title: 'Remove room?', message: `Remove "${roomName}" from this property form? The change will take effect when you save the listing.`, confirmLabel: 'Remove room'})) return;
    roomElement.remove();
}

function parseHttpsImageUrl(raw) {
    const value = raw.trim();
    if (!value) return '';
    const url = new URL(value);
    if (url.protocol !== 'https:') throw new Error('Image URLs must begin with https://');
    return value;
}

async function saveListing(event) {
    event.preventDefault();
    if (HomeboundStore.configured && !activeOwner) {
        showToast('Sign in as an approved landlord first.', 'error'); return;
    }
    const field = id => document.getElementById(id).value.trim();
    const roomEls = [...document.querySelectorAll('.listing-room-form')];
    const button = document.getElementById('saveListingButton');
    homeboundRequireFormEmails();
    if (!document.getElementById('listingEditorForm').reportValidity()) return;
    try {
        if (!roomEls.length) throw new Error('Each property needs at least one room.');
        const mainPhotoZone = document.getElementById('listingMainDrop');
        if (!editingListingId && !(mainPhotoZone?.pendingFiles?.length || mainPhotoZone?.existingImages?.length)) {
            mainPhotoZone?.scrollIntoView({block:'center', behavior:'smooth'});
            throw new Error('A main property photo is required. Please choose or drag a photo before saving the new listing.');
        }
        if (field('listingPhone').length < 7) throw new Error('Enter a valid owner contact phone number.');
        const prepared = roomEls.map(el => {
            const read = className => el.querySelector('.' + className).value.trim();
            const priceText = read('room-price');
            const price = Number(priceText);
            if (!priceText || !Number.isInteger(price) || price < 0) throw new Error('Room rates must be whole peso amounts.');
            const amenities = [...el.querySelectorAll('.room-amenity-checkbox:checked')].map(input => input.value)
                .concat([...el.querySelectorAll('.custom-amenity')].map(input => input.value));
            const totalCapacity = Number(read('room-capacity'));
            if (!Number.isInteger(totalCapacity) || totalCapacity < 1 || totalCapacity > 100)
                throw new Error('Each room needs a total bed capacity from 1 to 100.');
            const beds=el.bedSlots.map(b=>({...b}));
            if (beds.length !== totalCapacity) throw new Error('Room bed slots do not match the capacity.');
            const result = { name: read('room-name'), price,
                capacity: `${totalCapacity} ${totalCapacity===1?'Bedspace':'Bedspaces'}`,
                totalCapacity, beds, note: read('room-note'),
                amenities, zone: el.querySelector('.image-dropzone') };
            syncBedCountStatus(result);
            if (!result.name) throw new Error('Every room needs a name and capacity.');
            return result;
        });
        if (new Set(prepared.map(r => r.name.toLowerCase())).size !== prepared.length)
            throw new Error('Room names must be unique within a property so tenants can be assigned accurately.');
        if (!field('listingTitle') || !field('listingOwner') || !field('listingLocation'))
            throw new Error('Enter property title, owner and full location.');
        button.disabled = true; button.textContent = 'Saving…';
        const imageWarnings = [];
        const rooms = [];
        for (const data of prepared) {
            const images = await collectZoneImages(data.zone,imageWarnings);
            const {zone, ...room} = data;
            rooms.push({...room, images});
        }
        const mainImages = await collectZoneImages(mainPhotoZone,imageWarnings);
        // No saving a newly created property with only a placeholder or room photo:
        // the main property image must actually upload (or persist in demo mode).
        if (!editingListingId && !mainImages[0]) {
            throw new Error('The required main property photo could not be uploaded. Check the image and connection, then try again. The listing was not saved.');
        }
        if (imageWarnings.length) {
            const message = `${imageWarnings.length} selected photo(s) failed to upload.\n\n${imageWarnings.join('\n').slice(0, 950)}\n\nSave the listing without those photos? Choose Cancel to keep the form open and retry.`;
            if (!await homeboundConfirm({title: 'Photo upload incomplete', message, confirmLabel: 'Save without failed photos', tone: 'warning'})) {
                throw new Error('Photo upload was unsuccessful. Your listing form is still open; check Supabase Storage and try saving again.');
            }
        }
        const prices = rooms.map(r => r.price);
        const minPrice = Math.min(...prices), maxPrice = Math.max(...prices);
        const old = editingListingId ? dormsData.find(d => d.id === editingListingId) : null;
        const payload = {
            title: field('listingTitle'), type: field('listingType'),
            locationZone: field('listingLocation'), distance: field('listingDistance'),
            note: field('listingNote'),
            lat: listingDraftCoordinates?.lat ?? null,
            lng: listingDraftCoordinates?.lng ?? null,
            ownerName: field('listingOwner'), ownerPhone: field('listingPhone'),
            mainImage: mainImages[0] || (editingListingId ? (rooms[0].images[0] || '') : ''),
            rooms, minPrice, maxPrice,
            priceRangeStr: minPrice === maxPrice ? `₱${minPrice.toLocaleString()} / mo`
                : `₱${minPrice.toLocaleString()} - ₱${maxPrice.toLocaleString()} / mo`,
            lastUpdated: 'Updated just now'
        };
        if (old) {
            const index = dormsData.findIndex(d => d.id === editingListingId);
            const update = {...old,...payload};
            dormsData[index] = HomeboundStore.configured ? await HomeboundStore.update(update) : update;
        } else {
            const created = HomeboundStore.configured ? await HomeboundStore.create(payload)
                : {...payload,id:`dorm-${Date.now()}`};
            dormsData.unshift(created);
        }
        closeModal('modalListingEditor');
        refreshListingViews();
        refreshDashboardStats();
        if (imageWarnings.length) {
            showToast(`Listing saved without ${imageWarnings.length} selected photo(s). ${imageWarnings[0]}`, 'error');
        } else showToast('Property, bed slots and room details saved successfully.', 'success');
    } catch (err) {
        showToast(`Could not save listing: ${err.message}`, 'error');
    } finally { button.disabled = false; button.textContent = 'Save Listing'; }
}

async function deleteListing(id) {
    const item = dormsData.find(d => d.id === id);
    if (!item) return;
    if (HomeboundStore.configured && item.ownerId !== activeOwner?.id) {
        showToast('You can only delete your own listings.', 'error'); return;
    }
    if (!await homeboundConfirm({title: 'Delete property?', message: `Delete "${item.title}" and all its rooms? This cannot be undone.`, confirmLabel: 'Delete property'})) return;
    try {
        if (HomeboundStore.configured) await HomeboundStore.remove(id);
        dormsData = dormsData.filter(d => d.id !== id);
        if (expandedOwnerListingId === id) closeOwnerRoomDetailsModal();
        refreshListingViews();
        showToast('Property listing deleted.', 'success');
    } catch (err) {
        showToast(`Listing was not deleted: ${err.message}`, 'error');
    }
}

/* ==========================================================================
   ANALYTICS & CHART.JS INTEGRATION
   ========================================================================== */

function initAnalyticsCharts() { renderAnalytics(); }

function refreshOwnerAnalyticsPeriod() {
    renderAnalytics();
    if (typeof renderHomeboundForecast === 'function') renderHomeboundForecast();
    requestAnimationFrame(() => {
        reportCharts.forEach(chart => { try {chart.resize();} catch (_) {} });
        try { hbForecastChart?.resize(); } catch (_) {}
    });
}

function printAnalyticsReport() {
    // Print the owner analytics section only, using the currently selected period.
    document.querySelectorAll('#tabContentAnalytics [data-analytics-view]').forEach(p=>p.classList.remove('hidden'));
    renderAnalytics();renderHomeboundForecast();
    requestAnimationFrame(()=>requestAnimationFrame(()=>{
        reportCharts.forEach(chart=>{try {chart.resize();}catch(_){}});
        try {hbForecastChart?.resize();}catch(_){}
        window.print();
    }));
}

/* ==========================================================================
   ADDITIONAL WORKFLOWS: TIME, PHOTO DROPZONES, INBOX, HOLDS AND ANALYTICS
   ========================================================================== */
function localDateISO(date) {
    const d = new Date(date);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function formatVisitTime(value) {
    if (!value) return '—';
    const [hour, minute] = String(value).slice(0,5).split(':').map(Number);
    if (!Number.isFinite(hour)) return String(value);
    return `${String(hour%12 || 12).padStart(2,'0')}:${String(minute).padStart(2,'0')} ${hour >= 12 ? 'PM' : 'AM'}`;
}
function getOwnerListings() {
    return HomeboundStore.configured ? dormsData.filter(d => d.ownerId === activeOwner?.id) : dormsData;
}
function getOwnerHoldList() {
    return HomeboundStore.configured ? ownerHolds : visitationsList;
}
function lookupPropertyName(id) { return dormsData.find(d => d.id === id)?.title || 'Property'; }
const STUDENT_HOLDS_KEY='homebound-student-holds';
const DISMISSED_HOLDS_KEY='homebound-hidden-hold-statuses';
function saveStudentHolds() {
    localStorage.setItem(STUDENT_HOLDS_KEY,JSON.stringify(studentHolds));
    // Preserve most recent single-hold value for compatibility with older tabs.
    if (studentHolds[0]) localStorage.setItem('homebound-active-hold',JSON.stringify(studentHolds[0]));
}
function restoreActiveHold() {
    try {
        const records=JSON.parse(localStorage.getItem(STUDENT_HOLDS_KEY) || 'null');
        const legacy=JSON.parse(localStorage.getItem('homebound-active-hold') || 'null');
        hiddenHoldStatuses=JSON.parse(localStorage.getItem(DISMISSED_HOLDS_KEY) || '{}') || {};
        const source=Array.isArray(records) ? records : (legacy ? [legacy] : []);
        const ids=new Set();
        studentHolds=source.filter(h=>h?.id && h?.token && !ids.has(h.id) && ids.add(h.id));
        activeUserHold=studentHolds[0] || null;
        if (studentHolds.length) saveStudentHolds();
    } catch (err) {
        console.warn('Could not restore saved hold requests:',err);
        studentHolds=[];activeUserHold=null;hiddenHoldStatuses={};
    }
    refreshHoldBanner();
    if (HomeboundStore.configured && studentHolds.length) refreshActiveHold();
}
function holdStatusLabel(status) {
    return ({'Pending Approval':'Pending owner review','Confirmed Visit':'Approved','Visited':'Visit completed',
        'Declined':'Declined','Cancelled by Student':'Cancelled','Expired':'Expired','Rented':'Rented'})[status] || status || 'Pending';
}
function holdStatusColor(status) {
    return status==='Confirmed Visit' || status==='Rented' ? 'text-green-700' :
        status==='Declined' || status==='Expired' ? 'text-rose-700' : 'text-amber-800';
}
function renderStudentHoldList() {
    const list=document.getElementById('studentHoldList');
    if (!list) return;
    list.innerHTML=studentHolds.map(h=>`<button type="button" onclick="selectStudentHold(${bedActionParams(h.id)})"
      class="block w-full text-left rounded-lg border p-2 text-xs ${activeUserHold?.id===h.id ?
          (h.status==='Confirmed Visit'?'border-green-500 bg-green-50':h.status==='Declined'?'border-rose-400 bg-rose-50':'border-amber-400 bg-amber-50') :
          'border-slate-200 hover:bg-slate-50'}">
      <span class="font-bold block">${escHtml(h.dormTitle || lookupPropertyName(h.dormId))}</span>
      <span class="block text-slate-600">${escHtml(h.roomName)} · ${escHtml(h.visitDate)} ${escHtml(formatVisitTime(h.visitTime))}</span>
      <span class="font-bold ${holdStatusColor(h.status)}">${escHtml(holdStatusLabel(h.status))}</span>
    </button>`).join('');
    const hold=activeUserHold;
    if (!hold) return;
    const status=hold.status || 'Pending Approval';
    const confirmed=status==='Confirmed Visit';
    const rented=status==='Rented';
    document.getElementById('holdConfirmationTitle').textContent='Your Hold Requests';
    const holdStatusNode=document.getElementById('holdRequestStatus');
    holdStatusNode.textContent=`Selected: ${holdStatusLabel(status)}`;
    holdStatusNode.className=`text-xs font-semibold ${holdStatusColor(status)}`;
    document.getElementById('holdRequestDescription').textContent=rented
      ? 'The landlord has recorded your rental. Contact them about your agreement and payment instructions.'
      : confirmed ? 'Your visitation was approved. Please attend at the agreed date and time.'
      : status==='Declined' ? 'The owner declined this request. You can submit another request or message the owner.'
      : status==='Cancelled by Student' ? 'You cancelled this request. Your other requests remain unchanged.'
      : status==='Expired' ? 'The request period has ended. You may submit a new request.'
      : 'Your visit request has been sent to the owner for review.';
    document.getElementById('cancelHoldButton').classList.toggle('hidden',!['Pending Approval','Confirmed Visit'].includes(status));
}
function refreshHoldBanner() {
    const banner=document.getElementById('activeHoldBanner');
    if (!banner) return;
    for (const hold of studentHolds) {
        if (!HomeboundStore.configured && hold.status==='Pending Approval' && hold.timestamp &&
            Date.now()-new Date(hold.timestamp).getTime()>86400000) {
            hold.status='Expired';
        }
    }
    const visible=studentHolds.filter(h=>hiddenHoldStatuses[h.id] !== h.status);
    if (!visible.length || currentPortal==='owner') {
        banner.classList.add('hidden');banner.classList.remove('flex');
    } else {
        const top=visible[0];
        banner.classList.remove('bg-amber-50','text-amber-800','border-amber-200','bg-rose-50','text-rose-800','border-rose-200','bg-green-50','text-green-800','border-green-200');
        const bannerColors=top.status==='Confirmed Visit' || top.status==='Rented' ?
            ['bg-green-50','text-green-800','border-green-200'] :
            top.status==='Declined' || top.status==='Expired' ?
            ['bg-rose-50','text-rose-800','border-rose-200'] :
            ['bg-amber-50','text-amber-800','border-amber-200'];
        banner.classList.add(...bannerColors);
        const statusIcon=banner.querySelector('i');
        if(statusIcon){statusIcon.classList.remove('text-amber-600','text-green-600','text-rose-600');statusIcon.classList.add(bannerColors[0]==='bg-green-50'?'text-green-600':bannerColors[0]==='bg-rose-50'?'text-rose-600':'text-amber-600');}
        const closeButton=banner.querySelector('button[aria-label="Dismiss hold updates"]');
        if(closeButton){closeButton.classList.remove('text-amber-700','text-rose-700','text-green-700');closeButton.classList.add(bannerColors[0]==='bg-green-50'?'text-green-700':bannerColors[0]==='bg-rose-50'?'text-rose-700':'text-amber-700');}
        document.getElementById('holdDormName').textContent=top.dormTitle || lookupPropertyName(top.dormId);
        document.getElementById('holdBannerSummary').textContent=`· ${holdStatusLabel(top.status)}${visible.length>1?` · ${visible.length} updates`:''}`;
        banner.classList.remove('hidden');banner.classList.add('flex');
    }
    if (studentHolds.length) renderStudentHoldList();
}
function dismissHoldBanner() {
    // Dismiss notices for their current statuses. A later approval/decline
    // or a newly submitted request will become visible automatically.
    for (const h of studentHolds) hiddenHoldStatuses[h.id]=h.status;
    localStorage.setItem(DISMISSED_HOLDS_KEY,JSON.stringify(hiddenHoldStatuses));
    refreshHoldBanner();
}
async function refreshActiveHold() {
    if (!studentHolds.length || !HomeboundStore.configured || holdStatusPollBusy) return;
    holdStatusPollBusy=true;
    let changed=false;
    try {
        // Old, completed requests are retained in history but do not need polling forever.
        const candidates=studentHolds.filter(h=>['Pending Approval','Confirmed Visit'].includes(h.status)).slice(0,30);
        const results=await Promise.allSettled(candidates.map(h=>HomeboundStore.getHold(h.id,h.token)));
        results.forEach((res,i)=>{
            if (res.status!=='fulfilled' || !res.value) return;
            const hold=candidates[i];
            if (hold.status!==res.value.status) {
                hold.status=res.value.status;
                hold.statusUpdatedAt=new Date().toISOString();
                changed=true;
            }
        });
        if (changed) saveStudentHolds();
    } catch (err) { console.warn('Could not refresh hold statuses:',err.message); }
    finally { holdStatusPollBusy=false;refreshHoldBanner(); }
}

async function loadOwnerHolds() {
    if (HomeboundStore.configured) {
        if (!activeOwner) return;
        try { ownerHolds = await HomeboundStore.listHolds(); }
        catch (err) { showToast(`Could not load hold requests: ${err.message}`, 'error'); }
    }
    renderAdminTables();
    refreshDashboardStats();
}
async function loadOwnerData() {
    if (HomeboundStore.configured && activeOwner) {
        try { await HomeboundStore.activateDueReservations(); }
        catch (e) { console.warn('Scheduled reservation activation:', e.message); }
    }
    await Promise.all([loadOwnerInbox(),loadOwnerHolds(),loadOwnerRentData(),loadAdvanceReservations()]);
    refreshDashboardStats();
    renderAnalytics();
}
function customAmenityTag(name) {
    return `<label class="inline-flex items-center gap-1 bg-brand-50 border border-brand-200 rounded-lg px-2 py-1">
      <input type="checkbox" class="custom-amenity sr-only" value="${escHtml(name)}" checked>
      <span>${escHtml(name)}</span><button type="button" onclick="confirmRemoveCustomAmenity(this)" aria-label="Remove amenity" class="text-rose-600 font-bold ml-1">×</button></label>`;
}
async function confirmRemoveCustomAmenity(button) {
    const label = button?.closest('label');
    if (label && await homeboundConfirm({title: 'Remove amenity?', message: 'Remove this custom amenity from the property form?', confirmLabel: 'Remove amenity'})) label.remove();
}
function addCustomAmenity(index) {
    const input = document.getElementById(`customAmenityInput-${index}`);
    const name = input.value.trim().slice(0,60);
    if (!name) return;
    const list = document.getElementById(`customAmenities-${index}`);
    if ([...document.querySelectorAll(`#editorRoom-${index} .room-amenity-checkbox, #editorRoom-${index} .custom-amenity`)]
       .some(el => el.value.toLowerCase() === name.toLowerCase())) {
        showToast('This amenity is already listed.', 'info'); return;
    }
    list.insertAdjacentHTML('beforeend',customAmenityTag(name));
    input.value = '';
}
function setZoneImages(id, existing = [], single = false) {
    const zone = document.getElementById(id);
    if (!zone) return;
    (zone.previewObjectUrls || []).forEach(url => URL.revokeObjectURL(url));
    zone.previewObjectUrls = [];
    zone.existingImages = [...existing];
    zone.pendingFiles = [];
    zone.singleImage = single;
    renderZoneImages(id);
}
function normalizeImageFile(file) {
    if (!(file instanceof File)) throw new Error('Drop an image saved on your computer (JPG, PNG or WEBP).');
    const ext = String(file.name || '').toLowerCase().split('.').pop();
    const inferred = {jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp'}[ext];
    const type = file.type || inferred;
    if (!imageTypes.includes(type) || (inferred && file.type && file.type !== inferred)) {
        throw new Error(`Unsupported file ${file.name}. Use JPG, PNG or WEBP.`);
    }
    if (!file.size) throw new Error(`${file.name} contains 0 bytes. Save the complete image to your Downloads folder, check that it opens, then drag it from Files/Downloads or use Choose File. Images dragged from a browser tab or cloud preview may be empty placeholders.`);
    if (file.size > 5 * 1024 * 1024) throw new Error(`${file.name} exceeds the 5 MB limit.`);
    return file.type ? file : new File([file], file.name, { type, lastModified:file.lastModified });
}
function validateImageFile(file) {
    return normalizeImageFile(file);
}
function setDroppedImages(id, files) {
    const zone = document.getElementById(id);
    if (!zone) return;
    try {
        const next = Array.from(files || []).map(normalizeImageFile);
        if (!next.length) throw new Error('No image files detected. Drag files from your computer or use Choose File.');
        if (zone.singleImage) {
            zone.pendingFiles = next.slice(0, 1);
            zone.existingImages = [];
        } else {
            const pending = zone.pendingFiles || [];
            const unique = next.filter(file => !pending.some(old => old.name === file.name && old.size === file.size && old.lastModified === file.lastModified));
            if ((zone.existingImages || []).length + pending.length + unique.length > 5)
                throw new Error('A room can contain up to five images. Remove a photo before adding another.');
            zone.pendingFiles = [...pending, ...unique];
        }
        renderZoneImages(id);
    } catch (err) {
        showToast(err.message, 'error');
    }
}
function handleImageSelection(event, id) {
    setDroppedImages(id, event.target.files);
    event.target.value = '';
}
async function handleImageDrop(event, id) {
    event.preventDefault();
    event.stopPropagation();

    // Copy DataTransfer data NOW, while the drop event is active. The browser
    // protects file data after the event ends, especially for cloud-backed files.
    const transfer = event.dataTransfer;
    const directFiles = Array.from(transfer?.files || []);
    const fileItems = Array.from(transfer?.items || []).filter(item => item.kind === 'file');
    const itemFiles = fileItems.map(item => item.getAsFile?.()).filter(Boolean);

    // Some Chromium/ChromeOS drags expose a 0-byte placeholder through .files
    // even though the Files app can supply the actual bytes through a handle.
    // Request handles synchronously during the drop event (before any await).
    const recoveryPromises = [];
    for (const item of fileItems) {
        if (typeof item.getAsFileSystemHandle === 'function') {
            try {
                recoveryPromises.push(Promise.resolve(item.getAsFileSystemHandle())
                    .then(handle => handle?.kind === 'file' ? handle.getFile() : null));
            } catch (_) { /* Other supported browser paths are tried below. */ }
        }
        if (typeof item.webkitGetAsEntry === 'function') {
            try {
                const entry = item.webkitGetAsEntry();
                if (entry?.isFile) {
                    recoveryPromises.push(new Promise(resolve =>
                        entry.file(resolve, () => resolve(null))));
                }
            } catch (_) { /* Continue with File objects already captured. */ }
        }
    }

    let files = directFiles.length ? directFiles : itemFiles;
    if (!files.length || files.some(file => file.size === 0)) {
        const resolved = await Promise.allSettled(recoveryPromises);
        const recoveredFiles = [...itemFiles, ...resolved
            .filter(result => result.status === 'fulfilled')
            .map(result => result.value)]
            .filter(file => file instanceof File && file.size > 0);
        if (!files.length) {
            files = recoveredFiles;
        } else {
            files = files.map(file => file.size > 0 ? file
                : (recoveredFiles.find(candidate => candidate.name === file.name)
                    || (files.length === 1 ? recoveredFiles[0] : null)
                    || file));
        }
    }

    if (!files.length) {
        showToast('No local image file was received. Save the image to your computer, then drag it from Files/Downloads or use Choose File.', 'error');
        return;
    }
    setDroppedImages(id, files);
}
function markImageDropzone(zone, isDragging) {
    if (!zone) return;
    zone.classList.toggle('border-brand-600', isDragging);
    zone.classList.toggle('bg-brand-50', isDragging);
    zone.classList.toggle('ring-2', isDragging);
    zone.classList.toggle('ring-brand-200', isDragging);
}
function setupImageDropHandling() {
    // Capture-phase delegation also works for room dropzones added after page load.
    // Prevent inline ondrop handlers from adding the same file twice.
    const targetZone = event => event.target instanceof Element ? event.target.closest('.image-dropzone') : null;
    document.addEventListener('dragenter', event => {
        const zone = targetZone(event);
        if (zone) markImageDropzone(zone, true);
    }, true);
    document.addEventListener('dragover', event => {
        const zone = targetZone(event);
        if (!zone) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        markImageDropzone(zone, true);
    }, true);
    document.addEventListener('dragleave', event => {
        const zone = targetZone(event);
        if (zone && (!event.relatedTarget || !zone.contains(event.relatedTarget))) markImageDropzone(zone, false);
    }, true);
    document.addEventListener('drop', event => {
        const zone = targetZone(event);
        if (!zone) {
            // Avoid browser navigation if a file is dropped just outside the box.
            if (!document.getElementById('modalListingEditor')?.classList.contains('hidden') && event.dataTransfer?.files?.length)
                event.preventDefault();
            return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        markImageDropzone(zone, false);
        handleImageDrop(event, zone.id);
    }, true);
    window.addEventListener('dragend', () => {
        document.querySelectorAll('.image-dropzone').forEach(zone => markImageDropzone(zone, false));
    });
}
async function removeZoneImage(id, which, index) {
    const zone = document.getElementById(id);
    if (!zone) return;
    const source = which === 'existing' ? zone.existingImages : zone.pendingFiles;
    if (!Array.isArray(source) || index < 0 || index >= source.length) return;
    if (!await homeboundConfirm({title: 'Remove photo?', message: 'Remove this photo from the property form? Changes to saved photos take effect when you save the listing.', confirmLabel: 'Remove photo'})) return;
    source.splice(index, 1);
    renderZoneImages(id);
}
function renderZoneImages(id) {
    const zone = document.getElementById(id);
    if (!zone) return;
    (zone.previewObjectUrls || []).forEach(url => URL.revokeObjectURL(url));
    zone.previewObjectUrls = [];
    const preview = zone.querySelector('.image-previews');
    if (!preview) return;
    const stored = (zone.existingImages || []).map((src, index) => ({src, kind:'existing', index}));
    const pending = (zone.pendingFiles || []).map((file, index) => {
        const src = URL.createObjectURL(file);
        zone.previewObjectUrls.push(src);
        return {src, kind:'pending', index};
    });
    preview.innerHTML = [...stored, ...pending].map(item => `<div class="relative w-20 h-20">
       <img src="${safeImageUrl(item.src)}" alt="Property photo" class="w-full h-full object-cover rounded-lg border border-slate-200">
       <button type="button" aria-label="Remove photo" onclick="removeZoneImage('${id}','${item.kind}',${item.index})" class="absolute -top-1 -right-1 rounded-full bg-rose-600 text-white w-5 h-5">×</button></div>`).join('');
    let notice = zone.querySelector('.image-upload-notice');
    if (!notice) {
        notice = document.createElement('p');
        notice.className = 'image-upload-notice text-[11px] text-slate-600 mt-2';
        preview.insertAdjacentElement('beforebegin', notice);
    }
    notice.textContent = pending.length
        ? `${pending.length} selected photo${pending.length === 1 ? '' : 's'} ready to upload when you save the listing.`
        : stored.length ? `${stored.length} saved photo${stored.length === 1 ? '' : 's'}.` : 'No photos selected yet.';
}
function fileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error('Could not read photo.'));
        reader.readAsDataURL(file);
    });
}
async function collectZoneImages(zone, warnings = []) {
    const urls = [...(zone.existingImages || [])];
    for (const file of (zone.pendingFiles || [])) {
        try {
            const publicUrl = HomeboundStore.configured
                ? await HomeboundStore.uploadImage(file)
                : await fileAsDataUrl(file);
            urls.push(publicUrl);
        } catch (err) {
            const section = zone.singleImage ? 'Main photo' : 'Room photo';
            const message = `${section} (${file.name}): ${err.message}`;
            console.error('Homebound photo upload failed:', message, err);
            warnings.push(message);
        }
    }
    return zone.singleImage ? urls.slice(0, 1) : urls;
}
setupImageDropHandling();
// All email fields in forms are mandatory when available to the user.
// The hidden landlord email in passcode-only demo mode is intentionally excluded.
function homeboundRequireFormEmails() {
    document.querySelectorAll('form input[type="email"]').forEach(input => {
        const isHiddenDemoLogin = input.id === 'ownerEmail' && !HomeboundStore.configured;
        input.required = !isHiddenDemoLogin;
        if (input.required) input.setAttribute('aria-required', 'true');
        else input.removeAttribute('aria-required');
    });
}
homeboundRequireFormEmails();
// New forms can be rendered after initial page load. Validate them as well.
document.addEventListener('focusin', event => {
    if (event.target?.matches?.('form input[type="email"]')) homeboundRequireFormEmails();
});
// Also cover any new email fields added by later-rendered forms.
new MutationObserver(changes => {
    if (changes.some(change => Array.from(change.addedNodes).some(node =>
        node.nodeType === 1 && (node.matches?.('form input[type="email"]') ||
            node.querySelector?.('form input[type="email"]'))))) {
        homeboundRequireFormEmails();
    }
}).observe(document.body, {childList: true, subtree: true});
function readSavedStudentConversations() {
    const records=[];
    for (let i=0;i<localStorage.length;i++) {
        const key=localStorage.key(i);
        if (!key?.startsWith('homebound-chat-')) continue;
        const listingId=key.slice('homebound-chat-'.length);
        try {
            const row=JSON.parse(localStorage.getItem(key));
            if (row?.id && row?.token) records.push({listingId,...row});
        } catch (_) {}
    }
    return records;
}
function renderStudentInbox() {
    const floating=document.getElementById('studentInboxFloating');
    if (!floating) return;
    floating.classList.toggle('hidden',currentPortal!=='student');
    const total=studentInboxRecords.reduce((sum,r)=>sum+r.unread,0);
    const badge=document.getElementById('studentUnreadBadge');
    badge.classList.toggle('hidden',!total);
    badge.textContent=String(Math.min(total,99));
    const advanceListingIds=new Set((typeof hbStudentAdvanceRecords!=='undefined'?hbStudentAdvanceRecords:[])
        .map(r=>r.listingId).filter(Boolean));
    const extraAdvance=[...advanceListingIds].filter(id=>!studentInboxRecords.some(r=>r.listingId===id));
    document.getElementById('studentInboxList').innerHTML=studentInboxRecords.map(r =>
        `<button type="button" onclick="openStudentConversation(${bedActionParams(r.listingId)})"
          class="flex items-center justify-between gap-2 w-full text-left border border-slate-200 hover:bg-brand-50 rounded-lg p-2">
            <span class="font-semibold">${escHtml(lookupPropertyName(r.listingId))}</span>
            ${r.unread ? `<span class="bg-rose-600 text-white text-[10px] rounded-full px-2 py-1">${r.unread} new</span>` : '<span class="text-slate-500 text-[10px]">Open chat</span>'}
          </button>`).join('') + extraAdvance.map(id=>
        `<button type="button" onclick="openStudentConversation(${bedActionParams(id)})" class="w-full text-left border border-slate-200 rounded-lg p-2 hover:bg-brand-50"><strong>${escHtml(lookupPropertyName(id))}</strong><span class="block text-[11px] text-slate-500">Advance request status · Open conversation</span></button>`
    ).join('');
    if(!studentInboxRecords.length && !extraAdvance.length)
        document.getElementById('studentInboxList').innerHTML='<p class="text-xs text-slate-500 p-2">No conversations yet. Open a listing and select “Ask Owner A Question” to start one.</p>';
}
async function pollStudentInbox() {
    if (studentInboxBusy) return;
    studentInboxBusy=true;
    try {
        const saved=readSavedStudentConversations();
        const result=[];
        for (const record of saved) {
            try {
                const messages=HomeboundStore.configured
                    ? await HomeboundStore.studentMessages(record.id,record.token)
                    : (demoConversations.find(c=>c.id===record.id)?.messages || []);
                const seen=new Set(record.seenOwnerIds || []);
                result.push({ ...record,
                    hasOwnerReply:(messages||[]).some(m=>m.sender!=='student'),
                    unread:(messages||[]).filter(m => m.sender!=='student' && !seen.has(m.id)).length });
            } catch (err) { console.warn('Unable to refresh one student conversation',err.message); }
        }
        studentInboxRecords=result;
        renderStudentInbox();
    } finally { studentInboxBusy=false; }
}
function toggleCommunityUpdates() {
    if (currentPortal !== 'student') return;
    const panel = document.getElementById('studentAnnouncementSection');
    if (!panel) return;
    const opening = panel.classList.contains('hidden');
    closeHomeboundToolPanels();
    if (opening) {
        panel.classList.remove('hidden');
        if (typeof loadPublicAnnouncements === 'function') void loadPublicAnnouncements();
        if (typeof hbMarkPublicAnnouncementsRead === 'function') hbMarkPublicAnnouncementsRead();
    }
    syncHomeboundToolButtons();
}
function closeHomeboundToolPanels() {
    document.getElementById('studentAnnouncementSection')?.classList.add('hidden');
    document.getElementById('studentInboxPanel')?.classList.add('hidden');
    document.getElementById('aiAssistantWindow')?.classList.add('hidden');
    syncHomeboundToolButtons();
}
function syncHomeboundToolButtons() {
    for (const [target, panel] of [
        ['studentToolAnnouncement', 'studentAnnouncementSection'],
        ['studentInboxFloating', 'studentInboxPanel'],
        ['homeboundFloatingTools', 'aiAssistantWindow']
    ]) {
        const host = document.getElementById(target);
        const button = target === 'homeboundFloatingTools' ? host?.querySelector('[aria-controls="aiAssistantWindow"]') : host?.querySelector('button');
        button?.setAttribute('aria-expanded', String(!document.getElementById(panel)?.classList.contains('hidden')));
    }
}
function toggleStudentInbox() {
    if (currentPortal !== 'student') return;
    const panel=document.getElementById('studentInboxPanel');
    const opening=panel.classList.contains('hidden');
    closeHomeboundToolPanels();
    if (opening) {
        panel.classList.remove('hidden');
        closeLiveChat();
        void pollStudentInbox();
    }
    syncHomeboundToolButtons();
}
async function openStudentConversation(listingId) {
    const dorm=dormsData.find(d=>d.id===listingId);
    if (!dorm) { showToast('This listing is no longer available.', 'error'); return; }
    document.getElementById('studentInboxPanel').classList.add('hidden');
    activeDormViewing=dorm;
    selectedRoomIndex=0;
    await openLiveChat(dorm.ownerName);
}
function markStudentChatSeen(messages) {
    if (!studentChatListingId || !studentConversationId) return;
    const key=`homebound-chat-${studentChatListingId}`;
    try {
        const saved=JSON.parse(localStorage.getItem(key) || '{}') || {};
        const seen=[...new Set([...(saved.seenOwnerIds || []),...messages.filter(m=>m.sender!=='student').map(m=>m.id)])].slice(-200);
        localStorage.setItem(key,JSON.stringify({id:studentConversationId,token:studentChatToken,seenOwnerIds:seen}));
        const record=studentInboxRecords.find(r=>r.listingId===studentChatListingId);
        if (record) {record.unread=0;record.seenOwnerIds=seen;renderStudentInbox();}
    } catch (_) {}
}
async function refreshStudentChat() {
    if (!studentChatListingId || document.getElementById('liveChatDrawer').classList.contains('hidden')) return;
    try {
        let messages = [];
        if (HomeboundStore.configured && studentConversationId) {
            messages = await HomeboundStore.studentMessages(studentConversationId,studentChatToken) || [];
        } else if (!HomeboundStore.configured && studentConversationId) {
            messages = demoConversations.find(c => c.id === studentConversationId)?.messages || [];
        }
        const box = document.getElementById('liveChatMessages');
        box.innerHTML = messages.length ? '' : '<p class="text-center text-slate-400 text-xs">Ask a question about this property to start a conversation.</p>';
        messages.forEach(m => appendChatMessage(m.body,m.sender,'liveChatMessages',m.created_at || m.createdAt));
        if(typeof renderAdvanceChatStatuses==='function') renderAdvanceChatStatuses();
        if (currentPortal==='student') markStudentChatSeen(messages);
    } catch (err) { console.warn('Chat refresh failed:',err.message); }
}
// Owner message counts are STUDENT messages not yet viewed, not conversation totals.
// Live counts/read cursors are owner-authorized in Supabase; demo cursors are persisted
// only for the local preview. System messages and the owner's replies are excluded.
let hbOwnerInboxRequestSerial = 0;
let hbOwnerChatOpenSerial = 0;
function hbOwnerChatVisible() {
    return currentPortal === 'owner' &&
      !document.getElementById('tabContentChats')?.classList.contains('hidden') &&
      document.visibilityState !== 'hidden' &&
      (typeof document.hasFocus !== 'function' || document.hasFocus());
}
function hbOwnerDemoChatName(conversation) {
    const id = String(conversation.id);
    const hold = [...getOwnerHoldList(),...studentHolds].filter(h =>
        String(h.conversationId || h.chat_conversation_id || '') === id)
      .sort((a,b)=>String(b.timestamp || b.created_at || '').localeCompare(String(a.timestamp || a.created_at || '')))[0];
    const advance = (typeof hbDemoAdvance !== 'undefined' ? hbDemoAdvance : [])
      .filter(a => String(a.conversationId || a.conversation_id || '') === id)
      .sort((a,b)=>String(b.createdAt || b.created_at || '').localeCompare(String(a.createdAt || a.created_at || '')))[0];
    const contact = advance || hold;
    const email = String(contact?.email || contact?.studentEmail || contact?.student_email || '').toLowerCase();
    const tenant = email && tenantRecords.find(t =>
      String(t.listing_id || t.listingId) === String(conversation.listingId) &&
      String(t.tenant_email || t.email || '').toLowerCase() === email);
    return String(tenant?.tenant_name || tenant?.tenantName ||
      contact?.studentName || contact?.student_name || 'Student inquiry');
}
function hbOwnerInboxCount() {
    return ownerConversations.reduce((sum,c)=>sum + (Number(c.unread_count) || 0),0);
}
function hbRenderOwnerInbox() {
    const badge=document.getElementById('badgeChatCount');
    const count=hbOwnerInboxCount();
    hbSetOwnerSidebarCount('badgeChatCount', count);
    if (badge) badge.setAttribute('aria-label',`${count} unread student message${count===1?'':'s'}`);
    const list=document.getElementById('ownerConversationList');
    if (!list) return;
    list.innerHTML=ownerConversations.length ? ownerConversations.map(c=>{
        const name = String(c.student_name || 'Student inquiry').trim() || 'Student inquiry';
        const listing = String(c.listing_title || c.listings?.title || lookupPropertyName(c.listing_id));
        const unseen = Number(c.unread_count) || 0;
        return `<button type="button" onclick="openOwnerConversation('${escHtml(c.id)}')"
          class="w-full text-left px-3 py-3 border rounded-lg transition ${ownerConversationId===c.id?'bg-brand-50 border-brand-500':'bg-white border-slate-200'} hover:bg-slate-50"
          aria-label="Open conversation with ${escHtml(name)} about ${escHtml(listing)}">
          <span class="flex items-center justify-between gap-2">
            <strong class="text-xs text-slate-900 break-words min-w-0">${escHtml(name)}</strong>
            ${unseen ? `<span class="shrink-0 inline-flex items-center justify-center rounded-full bg-brand-600 text-white text-[10px] font-bold min-w-5 px-1.5 h-5" aria-label="${unseen} unread messages">${unseen}</span>` : ''}
          </span>
          <span class="block text-[11px] text-slate-600 mt-1 break-words">${escHtml(listing)}</span>
          <span class="block text-[10px] text-slate-400 mt-1">${escHtml(hbChatTimestamp(c.updated_at||c.updatedAt))}</span>
        </button>`;
    }).join('') : '<p class="p-3 text-xs text-slate-400">No student messages yet.</p>';
}
async function loadOwnerInbox({skipOpen=false} = {}) {
    const serial=++hbOwnerInboxRequestSerial;
    let conversations;
    if (HomeboundStore.configured) {
        if (!activeOwner) return;
        // This RPC resolves verified student names and aggregates unread student messages.
        try {
            const {data,error}=await HomeboundStore.getClient().rpc('homebound_owner_chat_inbox');
            if (error) throw error;
            conversations=Array.isArray(data)?data:[];
        } catch(err) {
            console.warn('Owner inbox failed:',err);
            showToast(`Could not load messages. Apply the owner inbox SQL migration: ${err.message}`,'error');
            return;
        }
    } else {
        conversations=[...demoConversations]
          .sort((a,b)=>String(b.updatedAt).localeCompare(String(a.updatedAt)))
          .map(c=>({id:c.id,listing_id:c.listingId,updated_at:c.updatedAt,
              student_name:hbOwnerDemoChatName(c),
              listing_title:lookupPropertyName(c.listingId),
              unread_count:(c.messages || []).filter(m=>m.sender==='student' &&
                !(c.ownerSeenStudentIds || []).includes(m.id)).length}));
    }
    if(serial!==hbOwnerInboxRequestSerial)return; // a fresher inbox refresh has completed
    ownerConversations=conversations;
    hbRenderOwnerInbox();
    renderOwnerOverviewDetails();
    // Do not auto-mark the selected conversation read while another owner tab
    // or browser tab is visible. That would wrongly clear its unread count.
    if(!skipOpen && hbOwnerChatVisible() && ownerConversationId &&
       ownerConversations.some(c=>String(c.id)===String(ownerConversationId)))
       await openOwnerConversation(ownerConversationId,false);
}
async function openOwnerConversation(id,refreshList=true) {
    const serial=++hbOwnerChatOpenSerial;
    ownerConversationId=id;
    const conv=ownerConversations.find(c=>String(c.id)===String(id));
    if(!conv) return;
    document.getElementById('ownerChatInput').disabled=false;
    document.getElementById('ownerChatSend').disabled=false;
    document.getElementById('ownerChatImage').disabled=false;
    const name=String(conv.student_name || 'Student inquiry');
    const listing=String(conv.listing_title || conv.listings?.title || lookupPropertyName(conv.listing_id));
    document.getElementById('ownerConversationTitle').textContent=`${name} · ${listing}`;
    const box=document.getElementById('ownerChatMessages');
    try {
        let messages;
        if (HomeboundStore.configured) {
            // Load the most recent 200 so the read marker covers the newest
            // messages that were actually rendered, not the oldest 200.
            const {data,error}=await HomeboundStore.getClient().from('chat_messages')
              .select('*').eq('conversation_id',id)
              .order('created_at',{ascending:false}).limit(200);
            if(error)throw error;
            messages=(data || []).reverse();
        } else {
            messages=demoConversations.find(c=>String(c.id)===String(id))?.messages || [];
        }
        if(serial!==hbOwnerChatOpenSerial || String(ownerConversationId)!==String(id))return;
        box.innerHTML='';
        messages.forEach(m=>appendChatMessage(m.body,m.sender,'ownerChatMessages',m.created_at || m.createdAt));
        if(hbOwnerChatVisible()) {
            const visibleStudents=messages.filter(m=>m.sender==='student' && m.id);
            if(visibleStudents.length) {
                if(HomeboundStore.configured) {
                    // Only the last student message ACTUALLY DISPLAYED is marked read.
                    // A concurrent/newer message will remain unread in the badge.
                    const last=visibleStudents[visibleStudents.length-1];
                    const {error}=await HomeboundStore.getClient().rpc('homebound_owner_mark_chat_read',{
                        p_conversation_id:id,p_last_visible_student_message_id:last.id
                    });
                    if(error) console.warn('Could not mark owner messages read:',error.message);
                } else {
                    const conversation=demoConversations.find(c=>String(c.id)===String(id));
                    if(conversation) {
                        conversation.ownerSeenStudentIds=[...new Set([
                            ...(conversation.ownerSeenStudentIds||[]),...visibleStudents.map(m=>m.id)
                        ])].slice(-1000);
                        saveDemoConversations();
                    }
                }
                await loadOwnerInbox({skipOpen:true});
            } else if(refreshList) hbRenderOwnerInbox();
        }
    } catch(err) {showToast(`Could not open chat: ${err.message}`,'error');}
}
let ownerImagePreviewUrl = null;
// Keep attachment action visible, even before the landlord has selected a chat.
function openOwnerImagePicker() {
    if (!ownerConversationId) {
        showToast('Select a student conversation first, then attach a photo.', 'info');
        return;
    }
    const input = document.getElementById('ownerChatImage');
    if (!input) {
        showToast('The photo picker could not be found. Refresh Homebound.', 'error');
        return;
    }
    input.disabled = false;
    input.click();
}
function clearOwnerImageAttachment() {
    if (ownerImagePreviewUrl) URL.revokeObjectURL(ownerImagePreviewUrl);
    ownerImagePreviewUrl = null;
    const input = document.getElementById('ownerChatImage');
    if (input) input.value = '';
    document.getElementById('ownerImagePreview')?.classList.add('hidden');
    const thumb = document.getElementById('ownerImageThumbnail');
    if (thumb) thumb.removeAttribute('src');
}
function previewOwnerChatImage(input) {
    const file = input?.files?.[0];
    if (!file) { clearOwnerImageAttachment(); return; }
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
        clearOwnerImageAttachment();
        showToast('Choose a JPG, PNG, or WEBP image smaller than 5 MB.', 'error');
        return;
    }
    if (ownerImagePreviewUrl) URL.revokeObjectURL(ownerImagePreviewUrl);
    ownerImagePreviewUrl = URL.createObjectURL(file);
    document.getElementById('ownerImageThumbnail').src = ownerImagePreviewUrl;
    document.getElementById('ownerImageFileName').textContent = file.name;
    document.getElementById('ownerImagePreview').classList.remove('hidden');
}
function readDemoChatImage(file) {
    return new Promise((resolve,reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not preview attached image.'));
        reader.readAsDataURL(file);
    });
}
async function sendOwnerReply(e) {
    e.preventDefault();
    const input = document.getElementById('ownerChatInput');
    const imageInput = document.getElementById('ownerChatImage');
    const imageFile = imageInput?.files?.[0] || null;
    const message = input.value.trim();
    if (!ownerConversationId || (!message && !imageFile)) return;
    const sendButton = document.getElementById('ownerChatSend');
    input.disabled = true;
    imageInput.disabled = true;
    sendButton.disabled = true;
    try {
        let body = message;
        if (imageFile) {
            const url = HomeboundStore.configured
                ? await HomeboundStore.uploadImage(imageFile)
                : await readDemoChatImage(imageFile);
            body = `${message}${message ? '\n' : ''}[HB_IMAGE:${url}]`;
        }
        if (HomeboundStore.configured) await HomeboundStore.ownerReply(ownerConversationId, body);
        else {
            const conversation = demoConversations.find(c => c.id === ownerConversationId);
            if (!conversation) throw new Error('Conversation not found. Refresh your inbox.');
            conversation.messages.push({id: crypto.randomUUID(), sender: 'owner', body,
                created_at: new Date().toISOString()});
            conversation.updatedAt = new Date().toISOString();
            saveDemoConversations();
        }
        input.value = '';
        clearOwnerImageAttachment();
        await openOwnerConversation(ownerConversationId);
        await loadOwnerInbox();
        refreshStudentChat();
        pollStudentInbox();
        showToast('Message sent.', 'success');
    } catch (err) { showToast(`Reply not sent: ${err.message}`, 'error'); }
    finally {
        input.disabled = false;
        imageInput.disabled = !ownerConversationId;
        sendButton.disabled = !ownerConversationId;
    }
}
function updateAIAssistant(force = false) {
    if (!force && aiContext === currentPortal) return;
    aiContext = currentPortal;
    aiChatRenderVersion += 1;

    // Delete history written by an older version of the AI chat feature.
    // Do not touch student-owner conversations or Supabase messages.
    try {
        localStorage.removeItem('homebound-ai-chat-history-v1-student');
        localStorage.removeItem('homebound-ai-chat-history-v1-owner');
    } catch (_) { /* Browser storage may be disabled. */ }

    const owner = currentPortal === 'owner';
    document.getElementById('aiAssistantTitle').textContent = owner ? 'Homebound Owner Assistant' : 'Homebound Listing Assistant';
    const input = document.getElementById('aiInput');
    input.placeholder = owner ? 'Ask about vacancies, pricing, or inquiries…' : 'Ask about budget, location, or amenities…';
    input.value = '';
    document.getElementById('aiChatBody').innerHTML = `<div class="bg-white border border-slate-200 rounded-xl p-3 shadow-sm space-y-2">
       <p>${owner ? 'Hi! I can suggest ways to improve your listings, handle inquiries and manage availability.' : 'Hi! I can help you find available properties based on your location, budget and preferred amenities.'}</p>
       <p class="font-bold">Try asking:</p>
       <div class="flex flex-col gap-2">${(owner ? ['How can I improve my occupancy?','Help review student requests','How should I manage pricing?'] : ['Show budget rooms under ₱3000','Find rooms near campus','Show places with Aircon and WiFi'])
           .map(prompt => `<button type="button" onclick="sendAIPrompt('${prompt.replaceAll("'","&#39;")}')" class="text-left text-brand-700 bg-brand-50 px-2 py-1.5 rounded-lg">${escHtml(prompt)}</button>`).join('')}</div>
       <p class="text-[10px] text-slate-400">Suggestions are based on information available in Homebound.</p></div>`;
}
function refreshDashboardStats() {
    const listings = getOwnerListings();
    const rooms = listings.flatMap(d => d.rooms);
    const available = rooms.reduce((sum,r)=>sum+displayBedSlots(r).filter(b=>b.status==='Available').length,0);
    const totalBeds=rooms.reduce((sum,r)=>sum+displayBedSlots(r).length,0);
    document.getElementById('statOccupancy').textContent = `${available} / ${totalBeds}`;
    const total = tenantRecords.filter(t => t.status === 'Active').reduce((sum,t) => sum + Number(t.monthly_rent || 0),0);
    const statRevenue = document.getElementById('statRevenue');
    if (statRevenue) statRevenue.textContent = `₱${total.toLocaleString()}`;
    renderAdminTables();
    renderOwnerOverviewDetails();
}

// Owner overview presentation only: reads existing records; never writes to Supabase.
let hbOverviewCalendarMonth = null;
let hbOverviewSelectedDate = null;

function hbOverviewGetScheduleEvents() {
    const entries = [];
    const add = (rawDate, label, section, icon, kind, recordId) => {
        const date = String(rawDate || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || recordId == null || String(recordId) === '') return;
        entries.push({date, label, section, icon, kind, recordId:String(recordId)});
    };
    const holds = getOwnerHoldList();
    holds.filter(h => h.status === 'Confirmed Visit').forEach(h => {
        const time = h.visit_time || h.visitTime || '';
        add(h.visit_date || h.visitDate,
            `Confirmed visitation · ${lookupPropertyName(h.listing_id || h.dormId)}${time ? ' · ' + formatVisitTime(time) : ''}`,
            'visitations', 'fa-calendar-check', 'hold', h.id);
    });
    tenantRecords.filter(t => t.status === 'Active' && t.planned_end_date).forEach(t =>
        add(t.planned_end_date, `Expected move-out · ${t.tenant_name || lookupPropertyName(t.listing_id)}`,
            'payments', 'fa-door-open', 'tenant', t.id));
    const reservations = typeof hbAdvanceOwnerRecords !== 'undefined' ? hbAdvanceOwnerRecords : [];
    reservations.filter(r => r.status === 'Approved' && !(r.activated_tenancy_id || r.activated)).forEach(r => {
        const property = lookupPropertyName(r.listing_id || r.listingId);
        add(r.move_in_date || r.moveIn, `Approved reservation move-in · ${property}`, 'reservations', 'fa-key', 'reservation', r.id);
        add(r.move_out_date || r.moveOut, `Scheduled reservation checkout · ${property}`, 'reservations', 'fa-calendar-days', 'reservation', r.id);
    });
    getPaymentViewRecords().filter(p => p.status !== 'Paid').forEach(p =>
        add(p.dueDate, `Rent due · ${p.tenantName || p.unitName}`, 'payments', 'fa-receipt', 'payment', p.id));
    return entries.sort((a,b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

function hbOverviewSelectDay(date) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return;
    hbOverviewSelectedDate = date;
    hbOverviewCalendarMonth = date.slice(0,7);
    hbOverviewRenderCalendar();
}

function hbOverviewChangeMonth(offset) {
    const month = hbOverviewCalendarMonth || currentPhilippineDate().slice(0,7);
    const [year, number] = month.split('-').map(Number);
    const target = new Date(Date.UTC(year, number-1+offset, 1));
    hbOverviewCalendarMonth = target.toISOString().slice(0,7);
    // Focus on today in the current month; otherwise select the first day.
    const today = currentPhilippineDate();
    hbOverviewSelectedDate = today.startsWith(hbOverviewCalendarMonth) ? today : `${hbOverviewCalendarMonth}-01`;
    hbOverviewRenderCalendar();
}

function hbOverviewRenderCalendar() {
    const grid = document.getElementById('hbOverviewCalendarGrid');
    const eventsNode = document.getElementById('hbOverviewSchedules');
    if (!grid || !eventsNode) return;
    const today = currentPhilippineDate();
    if (!hbOverviewCalendarMonth) hbOverviewCalendarMonth = today.slice(0,7);
    if (!hbOverviewSelectedDate || !hbOverviewSelectedDate.startsWith(hbOverviewCalendarMonth))
        hbOverviewSelectedDate = today.startsWith(hbOverviewCalendarMonth) ? today : `${hbOverviewCalendarMonth}-01`;
    const [year, month] = hbOverviewCalendarMonth.split('-').map(Number);
    const firstWeekday = new Date(Date.UTC(year,month-1,1)).getUTCDay();
    const days = new Date(Date.UTC(year,month,0)).getUTCDate();
    const monthName = new Intl.DateTimeFormat('en-PH',{month:'long',year:'numeric',timeZone:'UTC'})
        .format(new Date(Date.UTC(year,month-1,1)));
    const label = document.getElementById('hbOverviewCalendarHeading');
    if (label) label.textContent = monthName;
    const events = hbOverviewGetScheduleEvents();
    const counts = new Map();
    for (const event of events) counts.set(event.date,(counts.get(event.date)||0)+1);
    let markup = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
        .map(day=>`<span class="hb-overview-weekday">${day}</span>`).join('');
    for (let i=0;i<firstWeekday;i++) markup += '<span class="hb-overview-day-empty" aria-hidden="true"></span>';
    for (let day=1;day<=days;day++) {
        const date = `${hbOverviewCalendarMonth}-${String(day).padStart(2,'0')}`;
        const count = counts.get(date)||0;
        const classes = ['hb-overview-day', date===today?'is-today':'', date===hbOverviewSelectedDate?'is-selected':''].filter(Boolean).join(' ');
        markup += `<button type="button" class="${classes}" onclick="hbOverviewSelectDay('${date}')"
            aria-pressed="${date===hbOverviewSelectedDate}" aria-label="${date}${count ? ', '+count+' scheduled reminder'+(count===1?'':'s') : ', no scheduled reminders'}" title="${date}${count ? ': '+count+' reminder(s)' : ''}">
            <span>${day}</span>${count ? '<i class="fa-solid fa-bell hb-overview-reminder-icon" aria-hidden="true"></i>' : ''}
            </button>`;
    }
    grid.innerHTML = markup;
    const header = document.getElementById('hbOverviewSelectedDayHeading');
    if (header) header.textContent = new Intl.DateTimeFormat('en-PH',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
        .format(new Date(`${hbOverviewSelectedDate}T00:00:00Z`));
    const daily = events.filter(e=>e.date === hbOverviewSelectedDate);
    eventsNode.innerHTML = daily.length ? daily.map(event=>`<button type="button" onclick="hbOverviewOpenScheduleRecord(${bedActionParams(event.section, event.kind, event.recordId)})" class="hb-overview-row hb-overview-record-link" title="Open this specific record">
        <i class="fa-solid ${event.icon}" aria-hidden="true"></i><span>${escHtml(event.label)}</span><i class="fa-solid fa-arrow-right" aria-hidden="true"></i></button>`).join('') :
        '<p class="hb-overview-empty">No reminders scheduled for this day.</p>';
}

// Owner Overview: open the exact selected calendar record, not only its tab.
// This is navigation-only. No hold, reservation, or payment is modified.
function hbOverviewFocusRecord(element) {
    if (!element || !element.isConnected) {
        showToast('This record is not currently visible. Refresh the management section.', 'info');
        return;
    }
    element.scrollIntoView({behavior:'smooth',block:'center',inline:'nearest'});
    element.classList.add('ring-2','ring-emerald-500','bg-emerald-50');
    setTimeout(() => element.classList.remove('ring-2','ring-emerald-500','bg-emerald-50'), 5500);
}

async function hbOverviewOpenScheduleRecord(section, kind, recordId) {
    if (currentPortal !== 'owner' || !recordId) return;
    if (section === 'payments' && (kind === 'tenant' || kind === 'payment')) {
        await openPrescriptiveTarget('payments',kind,recordId);
        return;
    }
    if (section === 'visitations' && kind === 'hold') {
        switchAdminTab('visitations');
        // The switch starts a load; wait for a definitive list before locating the row.
        await loadOwnerHolds();
        if (document.getElementById('tabContentVisitations')?.classList.contains('hidden')) return;
        const card = [...document.querySelectorAll('#tabContentVisitations [data-hb-hold-id]')]
            .find(el => el.dataset.hbHoldId === String(recordId));
        hbOverviewFocusRecord(card);
        return;
    }
    if (section === 'reservations' && kind === 'reservation') {
        switchAdminTab('reservations');
        await loadAdvanceReservations();
        if (document.getElementById('tabContentReservations')?.classList.contains('hidden')) return;
        // Reservation cards can live in either pending or reviewed sections, and
        // history may be filtered/sorted. Find the actual card by its stable ID.
        const card = [...document.querySelectorAll('#tabContentReservations [data-hb-reservation-id]')]
            .find(el => el.dataset.hbReservationId === String(recordId));
        hbOverviewFocusRecord(card);
    }
}

function hbOverviewPrescriptivePeriod() {
    // Recommendations in Overview always cover the latest 12 calendar months.
    // They do not silently inherit a filter chosen on the separate Analytics page.
    const [year,month] = currentPhilippineDate().slice(0,7).split('-').map(Number);
    const months = Array.from({length:12},(_,i)=>{
        const day = new Date(Date.UTC(year, month-1-11+i, 1));
        const key = day.toISOString().slice(0,7);
        return {key, label:new Intl.DateTimeFormat('en-PH',{month:'short',year:'numeric',timeZone:'UTC'}).format(day)};
    });
    return {valid:true,start:months[0].key,end:months[months.length-1].key,months};
}

function hbOverviewPrescriptiveOccupancy(period, listings) {
    const capacity = listings.reduce((sum,d)=>sum+(d.rooms||[]).reduce((n,r)=>n+displayBedSlots(r).length,0),0);
    return period.months.map(m=>{
        const [year,month] = m.key.split('-').map(Number);
        const days = new Date(Date.UTC(year,month,0)).getUTCDate();
        const first=`${m.key}-01`,last=`${m.key}-${String(days).padStart(2,'0')}`;
        let occupiedDays=0;
        for(const tenant of tenantRecords) {
            if(!tenant.start_date || !listings.some(d=>d.id===tenant.listing_id)) continue;
            const ending = tenant.status==='Ended' ? tenant.end_date : (tenant.planned_end_date||last);
            if(!ending) continue;
            const a=tenant.start_date>first?tenant.start_date:first;
            const b=ending<last?ending:last;
            if(a<=b) occupiedDays+=Math.round((Date.parse(`${b}T00:00:00Z`)-Date.parse(`${a}T00:00:00Z`))/86400000)+1;
        }
        return capacity && tenantRecords.length ? Math.round(Math.min(100,occupiedDays/(capacity*days)*1000))/10 : null;
    });
}

function renderOwnerOverviewDetails() {
    const overview = document.getElementById('tabContentOverview');
    if (!overview) return;
    const listings = getOwnerListings();
    const beds = listings.flatMap(d => (d.rooms||[]).flatMap(r=>displayBedSlots(r)));
    const occupied = beds.filter(b=>b.status==='Occupied').length;
    const pct = beds.length ? Math.round(occupied/beds.length*100) : 0;
    const payments = getPaymentViewRecords();
    const today = currentPhilippineDate();
    const month = today.slice(0,7);
    // Both segments refer to rent DUE this month, not money received during a
    // different billing period. Cross-month collections are excluded from this bar.
    const thisMonth = payments.filter(p=>String(p.dueDate||'').startsWith(month));
    const due = thisMonth.reduce((n,p)=>n+Number(p.amount||0),0);
    const paid = thisMonth.filter(p=>p.status==='Paid').reduce((n,p)=>n+Number(p.amount||0),0);
    const unpaid = Math.max(0,due-paid);
    const paidPct = due>0 ? Math.min(100,Math.max(0,paid/due*100)) : 0;
    const set = (id,val) => { const n=document.getElementById(id); if(n)n.textContent=val; };
    const monthLabel = new Intl.DateTimeFormat('en-PH',{month:'long',year:'numeric',timeZone:'Asia/Manila'}).format(new Date());
    set('hbOverviewMonth',monthLabel);
    set('ownerOverviewDate',monthLabel);
    set('hbOverviewFinanceMonth',monthLabel);
    set('statRevenue',formatPeso(tenantRecords.filter(t=>t.status==='Active').reduce((n,t)=>n+Number(t.monthly_rent||0),0)));
    set('hbOverviewAllPaid',formatPeso(payments.filter(p=>p.status==='Paid').reduce((n,p)=>n+Number(p.amount||0),0)));
    set('hbOverviewAllUnpaid',formatPeso(payments.filter(p=>p.status!=='Paid').reduce((n,p)=>n+Number(p.amount||0),0)));
    set('hbOverviewFinanceRate',due ? `${paidPct.toFixed(0)}% collected` : 'No dues recorded');
    set('hbOverviewDonutValue',`${pct}%`);
    set('hbOverviewDueTotal',formatPeso(due));
    set('hbOverviewPaidDetail',formatPeso(paid));
    set('hbOverviewUnpaidDetail',formatPeso(unpaid));
    const donut=document.getElementById('hbOverviewDonut');
    if(donut){donut.style.setProperty('--hb-occupancy',`${pct}%`);donut.setAttribute('aria-label',`${pct}% of ${beds.length} beds marked occupied`);}
    const bar=document.getElementById('hbOverviewPaidBar');
    if(bar) bar.style.width=`${paidPct}%`;
    const progress=document.getElementById('hbOverviewFinanceProgress');
    if(progress){progress.setAttribute('aria-valuenow',String(Math.round(paidPct)));progress.setAttribute('aria-valuetext',due ? `${formatPeso(paid)} paid out of ${formatPeso(due)} due this month` : 'No recorded rent dues this month');}
    set('hbOverviewFinanceNote',due ? 'The progress bar compares payments marked paid with dues scheduled for this month.' : 'No dues recorded for this month; the bar does not indicate a collection rate.');
    const propertyBars=document.getElementById('hbOverviewPropertyBars');
    if(propertyBars){
        const rows=listings.map(d=>{
            const slots=(d.rooms||[]).flatMap(r=>displayBedSlots(r));
            const used=slots.filter(b=>b.status==='Occupied').length;
            const rate=slots.length ? used/slots.length : 0;
            return {d,used,total:slots.length,rate};
        }).sort((a,b)=>b.rate-a.rate || b.used-a.used || String(a.d.title).localeCompare(String(b.d.title)));
        propertyBars.innerHTML=rows.length ? rows.map(row=>`<div class="hb-overview-property-row">
            <div><button type="button" class="hb-overview-property-link" onclick="openPrescriptiveTarget(${bedActionParams('listings','listing',row.d.id)})" title="Open ${escHtml(row.d.title)} in My Properties" aria-label="Open ${escHtml(row.d.title)} in My Properties">${escHtml(row.d.title)}</button><small>${row.used}/${row.total} occupied · ${(row.rate*100).toFixed(0)}%</small></div>
            <div class="hb-overview-track"><span style="width:${(row.rate*100).toFixed(1)}%"></span></div></div>`).join('') :
            '<p class="hb-overview-empty">No properties yet. Open My Properties to add one.</p>';
    }
    hbOverviewRenderCalendar();
    const holds=getOwnerHoldList();
    const reservations=typeof hbAdvanceOwnerRecords !== 'undefined' ? hbAdvanceOwnerRecords : [];
    const activity=[];
    const addActivity=(raw,label,section,icon)=>{
        const value=String(raw||'');if(!/^\d{4}-\d{2}-\d{2}/.test(value))return;
        activity.push({time:value,label,section,icon});
    };
    holds.forEach(h=>addActivity(h.created_at||h.timestamp,`Visitation request · ${lookupPropertyName(h.listing_id || h.dormId)}`,'visitations','fa-calendar-check'));
    reservations.forEach(r=>addActivity(r.created_at||r.createdAt,`Advance reservation · ${lookupPropertyName(r.listing_id || r.listingId)}`,'reservations','fa-calendar-days'));
    ownerConversations.forEach(c=>addActivity(c.updated_at||c.updatedAt,`Student conversation · ${lookupPropertyName(c.listing_id || c.listingId)}`,'chats','fa-comments'));
    payments.filter(p=>p.paidAt).forEach(p=>addActivity(p.paidAt,`Payment marked paid · ${p.tenantName || p.unitName}`,'payments','fa-check-circle'));
    activity.sort((a,b)=>b.time.localeCompare(a.time));
    const node=document.getElementById('hbOverviewActivity');
    if(node)node.innerHTML=activity.length ? activity.slice(0,8).map(a=>`<button type="button" onclick="switchAdminTab('${a.section}')" class="hb-overview-row"><i class="fa-solid ${a.icon}" aria-hidden="true"></i><span>${escHtml(a.label)}</span><small>${escHtml(hbChatTimestamp(a.time))}</small></button>`).join('') : '<p class="hb-overview-empty">No recent recorded activity.</p>';
    // Move recommendations to Overview and keep them independent of the Analytics filter.
    const period=hbOverviewPrescriptivePeriod();
    renderPrescriptiveAnalytics(period,listings,ownerConversations,holds,payments,hbOverviewPrescriptiveOccupancy(period,listings));
}
function analyticsKpi(label,value,detail) {
    return `<div class="rounded-xl border border-slate-200 p-4 bg-slate-50"><div class="text-xs uppercase tracking-wider font-bold text-slate-500">${escHtml(label)}</div>
      <div class="text-2xl font-black text-slate-900 mt-2">${escHtml(value)}</div><div class="text-[11px] text-slate-500 mt-1">${escHtml(detail)}</div></div>`;
}
function analyticsAdvice(title,detail) {
    return `<div class="p-3 border border-slate-200 rounded-lg bg-slate-50"><strong class="block text-slate-900 mb-1">${escHtml(title)}</strong><p class="text-slate-600">${escHtml(detail)}</p></div>`;
}
// Month filters are shared by the owner analytics charts and their detail tables.
// Analytics' All Data rent totals follow the landlord's Current Tenants view.
// Archiving an active tenant hides it from Current Tenants without deleting rent
// history; ended and archived tenancies are not counted in this view.
function homeboundAnalyticsCurrentTenantIds() {
    return new Set(tenantRecords
        .filter(t => t.status === 'Active' && !hbTenantIsArchived(t))
        .map(t => String(t.id)));
}

function homeboundAnalyticsMonths() {
    const control = document.getElementById('analyticsPeriodFilter');
    const mode = control?.value || 'all';
    const inputs = document.getElementById('analyticsRangeControls');
    inputs?.classList.toggle('hidden', mode !== 'range');
    const today=currentPhilippineDate().slice(0,7);
    const now = new Date(Number(today.slice(0,4)),Number(today.slice(5,7))-1,1);
    const initial = new Date(now.getFullYear(),now.getMonth()-5,1);
    const defaultStart = `${initial.getFullYear()}-${String(initial.getMonth()+1).padStart(2,'0')}`;
    const fromInput=document.getElementById('analyticsStartMonth');
    const toInput=document.getElementById('analyticsEndMonth');
    if(fromInput && !fromInput.value) fromInput.value=defaultStart;
    if(toInput && !toInput.value) toInput.value=today;
    const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
    const currentTenantIds = homeboundAnalyticsCurrentTenantIds();
    const recordedDates = [
        ...ownerConversations.map(c=>c.created_at||c.createdAt||c.updated_at||c.updatedAt),
        ...getOwnerHoldList().map(h=>h.created_at||h.timestamp||h.visit_date||h.visitDate),
        ...tenantRecords.filter(t=>currentTenantIds.has(String(t.id))).map(t=>t.start_date),
        ...rentRecords.filter(r=>currentTenantIds.has(String(r.tenancy_id))).map(r=>r.due_date)
    ].map(d=>String(d||'').slice(0,7)).filter(k=>monthPattern.test(k));
    // "All data" includes every recorded due, including installments dated after
    // the current month. Otherwise a tenant marked Paid for a future due date is
    // visible in Tenants & Rent but incorrectly omitted from the Analytics totals.
    const sortedRecordedMonths=recordedDates.sort();
    const earliest=sortedRecordedMonths.length ? [sortedRecordedMonths[0],today].sort()[0] : defaultStart;
    const latest=sortedRecordedMonths.length ? [sortedRecordedMonths.at(-1),today].sort().at(-1) : today;
    let start=mode==='monthly'?today:mode==='range'?fromInput?.value:earliest;
    let end=mode==='monthly'?today:mode==='range'?toInput?.value:latest;
    if(!monthPattern.test(start||'')||!monthPattern.test(end||'')||start>end){
        document.getElementById('analyticsDateError')?.classList.remove('hidden');
        return {months:[],start:null,end:null,mode,valid:false};
    }
    document.getElementById('analyticsDateError')?.classList.add('hidden');
    const count=(Number(end.slice(0,4))-Number(start.slice(0,4)))*12+Number(end.slice(5,7))-Number(start.slice(5,7))+1;
    const months=Array.from({length:count},(_,i)=>{
        const d=new Date(Number(start.slice(0,4)),Number(start.slice(5,7))-1+i,1);
        return {key:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,label:d.toLocaleString('en-PH',{month:'short',year:'numeric'})};
    });
    return {months,start,end,mode,valid:true};
}

// Jump from an analytics recommendation to its specific tenant, payment,
// property/room or conversation. All targeting uses IDs from already-loaded owner data.
async function openPrescriptiveTarget(tab, kind, id, roomName = '') {
    if (currentPortal !== 'owner' || !['payments', 'listings', 'chats'].includes(tab)) return;
    switchAdminTab(tab);
    const highlight = element => {
        if (!element) {
            showToast('The related record is no longer available. Refresh this section to update the recommendation.', 'info');
            return;
        }
        element.scrollIntoView({behavior:'smooth',block:'center',inline:'nearest'});
        element.classList.add('ring-2','ring-emerald-500','bg-emerald-50');
        setTimeout(() => element.classList.remove('ring-2','ring-emerald-500','bg-emerald-50'), 5500);
    };
    if (tab === 'payments' && ['tenant','payment'].includes(kind)) {
        // Clear the search and payment filter before navigating to a related tenant.
        const statusFilter = document.getElementById('paymentStatusFilter');
        const tenantSearch = document.getElementById('hbTenantSearch');
        if (statusFilter) statusFilter.value = 'all';
        if (tenantSearch) tenantSearch.value = '';
        if (ownerRentLoadInProgress) {
            // Do not compete with a Supabase load started by switchAdminTab.
            for (let i=0;i<20 && ownerRentLoadInProgress;i++)
                await new Promise(resolve => setTimeout(resolve,100));
        }
        const payment = kind === 'payment' ? rentRecords.find(p => String(p.id) === String(id)) : null;
        const tenantId = payment ? payment.tenancy_id : id;
        const targetTenant = tenantRecords.find(t => String(t.id) === String(tenantId));
        if (!targetTenant) {
            showToast('The affected tenant record could not be found. Try refreshing your rent data.', 'info');
            return;
        }
        // Ended/manually archived tenants can only appear inside Archive.
        hbTenantArchiveView = hbTenantIsArchived(targetTenant);
        renderRentTracker();
        const tenantCard = [...document.querySelectorAll('#adminPaymentsTable [data-hb-tenant-id]')]
            .find(card => card.dataset.hbTenantId === String(tenantId));
        if (tenantCard) highlight(tenantCard);
        openTenantRentDetails(tenantId, payment?.id || null);
        return;
    }
    if (tab === 'listings' && ['listing','room'].includes(kind)) {
        if (!getOwnerListings().some(d => String(d.id) === String(id))) {
            showToast('The referenced property is no longer in My Properties.', 'info');
            return;
        }
        // Prescriptive Analytics links now open the same owner-only room modal
        // rather than trying to expand a card inline.
        const listingIndex = dormsData.findIndex(d => String(d.id) === String(id));
        openOwnerRoomDetailsModal(listingIndex);
        if (roomName) {
            const roomIndex = dormsData[listingIndex].rooms.findIndex(r => r.name === roomName);
            if (roomIndex >= 0) selectOwnerRoomModalRoom(roomIndex);
        }
        return;
    }
    if (tab === 'chats' && kind === 'conversation') {
        await loadOwnerInbox();
        if (!ownerConversations.some(c => String(c.id) === String(id))) {
            showToast('This conversation is no longer available in Messages.', 'info');
            return;
        }
        await openOwnerConversation(id);
        highlight(document.getElementById('ownerChatMessages'));
        document.getElementById('ownerChatInput')?.focus({preventScroll:true});
    }
}

// Prescriptive analytics uses only existing Homebound records. Never invent data,
// automatically edit listings, or turn an estimate into a confirmed outcome.
function renderPrescriptiveAnalytics(period, listings, chats, holds, payments, occupancySeries) {
    const target = document.getElementById('analyticsPrescriptiveRecommendations');
    if (!target) return;
    if (!period.valid) {
        target.innerHTML = '<p class="text-xs text-slate-600">Choose a valid month range to view recommendations.</p>';
        return;
    }

    const inPeriod = date => {
        const month = String(date || '').slice(0, 7);
        return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month >= period.start && month <= period.end;
    };
    const candidates = [];
    const add = (priority, icon, title, evidence, action, outcome, tab, buttonLabel, targetKind, targetId, roomName = '') => {
        candidates.push({priority, icon, title, evidence, action, outcome, tab, buttonLabel, targetKind, targetId, roomName});
    };

    // Prioritize outstanding obligations in the selected period; paid status is
    // already computed by getPaymentViewRecords() using recorded due/paid dates.
    const overdue = payments.filter(p => inPeriod(p.dueDate) && p.status === 'Overdue');
    if (overdue.length) {
        const amount = overdue.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const firstOverdue = [...overdue].sort((a,b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0];
        add(1, 'fa-file-invoice-dollar', 'Follow up on overdue rent',
            `${overdue.length} overdue payment${overdue.length===1?'':'s'} totaling ${formatPeso(amount)} in the selected period.`,
            'Review outstanding installments and contact affected tenants about payment arrangements.',
            'Reduce overdue balances and improve collection follow-through.',
            'payments', `Open ${firstOverdue.tenantName || 'affected tenant'}`, 'payment', firstOverdue.id);
    }

    // Historical occupancy comparison: four complete, non-null months are
    // required. Monthly occupancy uses current bed capacity as an estimate.
    const currentMonth = currentPhilippineDate().slice(0, 7);
    const complete = period.months.map((m, i) => ({key:m.key, value:occupancySeries[i]}))
        .filter(m => m.key < currentMonth && Number.isFinite(m.value));
    if (complete.length >= 4) {
        const latest = complete.slice(-2);
        const previous = complete.slice(-4,-2);
        const average = items => items.reduce((sum, item) => sum+item.value, 0)/items.length;
        const recentAvg = average(latest), priorAvg = average(previous);
        if (priorAvg - recentAvg >= 10) {
            const reviewRooms = listings.flatMap(d => (d.rooms || []).map(room => ({
                listing: d, room, free: displayBedSlots(room).filter(b => b.status === 'Available').length
            }))).sort((a,b) => b.free - a.free);
            const reviewRoom = reviewRooms[0];
            if (reviewRoom) add(2, 'fa-chart-line', 'Investigate declining occupancy',
                `Estimated average occupancy fell from ${priorAvg.toFixed(1)}% to ${recentAvg.toFixed(1)}% across the last two pairs of completed months. Start with ${reviewRoom.listing.title} / ${reviewRoom.room.name}, which currently has ${reviewRoom.free} available bed${reviewRoom.free===1?'':'s'}. This does not establish the cause of the decline.`,
                'Inspect vacant bed listings, confirm upcoming move-outs, and review pricing and photos.',
                'Improve bed utilization and reduce extended vacancy periods.',
                'listings', `Open ${reviewRoom.room.name}`, 'room', reviewRoom.listing.id, reviewRoom.room.name);
        }
    }

    // A fall in completed-month collections is a prompt to investigate, not
    // proof of a specific cause. Exclude the current partial month.
    const collectedMonths = period.months.filter(m => m.key < currentMonth);
    if (collectedMonths.length >= 2) {
        const prevKey = collectedMonths.at(-2).key;
        const recentKey = collectedMonths.at(-1).key;
        const receipts = key => payments.filter(p => p.paidAt && String(p.paidAt).startsWith(key));
        const prevReceipts = receipts(prevKey), recentReceipts = receipts(recentKey);
        const total = items => items.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
        const previousAmount = total(prevReceipts), recentAmount = total(recentReceipts);
        if (prevReceipts.length >= 2 && recentReceipts.length >= 2 && previousAmount > 0 && recentAmount <= previousAmount * 0.8) {
            const tenancyProperty = new Map(tenantRecords.map(t => [t.id, t.listing_id]));
            const paidFor = (propertyId, rows) => rows.filter(p => tenancyProperty.get(p.tenantId) === propertyId)
                .reduce((sum,p) => sum + (Number(p.amount) || 0), 0);
            const biggestDrop = listings.map(listing => ({listing, difference:paidFor(listing.id,prevReceipts)-paidFor(listing.id,recentReceipts)}))
                .sort((a,b) => b.difference-a.difference)[0];
            if (biggestDrop && biggestDrop.difference > 0) add(2.5, 'fa-chart-column', 'Investigate lower rent collections',
                `Recorded paid receipts changed from ${formatPeso(previousAmount)} in ${prevKey} to ${formatPeso(recentAmount)} in ${recentKey}. ${biggestDrop.listing.title} accounts for ${formatPeso(biggestDrop.difference)} of the recorded decrease.`,
                'Check for overdue balances, changes in occupied beds, and any unrecorded payments.',
                'Identify the cause of the decline and protect predictable cash flow.',
                'listings', `Open ${biggestDrop.listing.title}`, 'listing', biggestDrop.listing.id);
        }
    }

    // Conversation counts are an interest signal, not a confirmed sales funnel.
    const periodChats = chats.filter(c => inPeriod(c.created_at || c.createdAt || c.updated_at || c.updatedAt));
    const periodHolds = holds.filter(h => inPeriod(h.created_at || h.timestamp || h.visit_date || h.visitDate));
    const interestGaps = listings.map(listing => {
        const inquiries = periodChats.filter(c => (c.listing_id || c.listingId) === listing.id).length;
        const visits = periodHolds.filter(h => (h.listing_id || h.dormId) === listing.id).length;
        const bedsFree = (listing.rooms || []).reduce((sum, room) =>
            sum + displayBedSlots(room).filter(b => b.status === 'Available').length, 0);
        return {listing, inquiries, visits, bedsFree};
    }).filter(r => r.inquiries >= 3 && r.visits * 2 < r.inquiries && r.bedsFree > 0)
      .sort((a,b) => (b.inquiries-b.visits) - (a.inquiries-a.visits));
    if (interestGaps.length) {
        const {listing, inquiries, visits, bedsFree} = interestGaps[0];
        const matchingChats = periodChats.filter(c => (c.listing_id || c.listingId) === listing.id && c.id)
            .sort((a,b) => String(b.updated_at || b.updatedAt || '').localeCompare(String(a.updated_at || a.updatedAt || '')));
        if (matchingChats.length) add(3, 'fa-comments', 'Turn property inquiries into viewings',
            `${listing.title}: ${inquiries} inquiry conversation${inquiries===1?'':'s'}, ${visits} visitation request${visits===1?'':'s'} in the selected period; ${bedsFree} bed${bedsFree===1?'':'s'} currently available.`,
            'Reply to outstanding inquiries, check listing clarity, and offer a suitable viewing time.',
            'Encourage more qualified visits for available beds.',
            'chats', `Open ${listing.title} conversation`, 'conversation', matchingChats[0].id);
    }

    // This is a current upcoming action, explicitly marked as a snapshot rather
    // than falsely claiming it was measured as a historical trend.
    const today = currentPhilippineDate();
    const nextMonth = new Date(`${today}T00:00:00Z`);
    nextMonth.setUTCDate(nextMonth.getUTCDate() + 30);
    const cutoff = nextMonth.toISOString().slice(0,10);
    const moveOuts = tenantRecords.filter(t => t.status === 'Active' &&
        t.planned_end_date && t.planned_end_date >= today && t.planned_end_date <= cutoff);
    if (moveOuts.length) {
        const earliest = [...moveOuts].sort((a,b)=>a.planned_end_date.localeCompare(b.planned_end_date))[0];
        add(4, 'fa-calendar-check', 'Prepare for expected move-outs',
            `${moveOuts.length} active tenanc${moveOuts.length===1?'y has':'ies have'} a planned move-out within 30 days; the earliest is ${earliest.planned_end_date}. (Current schedule, not a confirmed vacancy.)`,
            'Confirm plans with tenants and prepare accurate availability dates before advertising.',
            'Reduce vacant days without promising an unconfirmed bed.',
            'payments', `Open ${earliest.tenant_name || 'tenant'} record`, 'tenant', earliest.id);
    }

    // Show at most three specific recommendations to keep the owner's view calm.
    const selected = candidates.sort((a,b) => a.priority-b.priority).slice(0,3);
    if (!selected.length) {
        const hasRecords = payments.some(p => inPeriod(p.dueDate) || inPeriod(p.paidAt)) ||
            periodChats.length > 0 || periodHolds.length > 0 ||
            tenantRecords.some(t => inPeriod(t.start_date) || inPeriod(t.end_date) ||
                (t.start_date && t.start_date.slice(0,7) <= period.end &&
                 (!t.end_date || t.end_date.slice(0,7) >= period.start)));
        target.innerHTML = `<div class="xl:col-span-3 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p class="text-sm font-semibold text-slate-800">${hasRecords ? 'No priority action flagged by the available records' : 'Not enough history for specific actions yet'}</p>
            <p class="text-xs text-slate-600 mt-1">${hasRecords
              ? 'Continue reviewing incoming payments, inquiries, and occupancy as new records are added.'
              : 'Record rent payments, tenancies, and student inquiries to generate evidence-based suggestions.'}</p>
        </div>`;
        return;
    }
    target.innerHTML = selected.map((item, index) => `
        <article class="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
            <div class="flex items-center gap-2 text-emerald-700">
                <i class="fa-solid ${item.icon}" aria-hidden="true"></i>
                <span class="text-[11px] font-bold uppercase tracking-wide">Suggested action ${index+1}</span>
            </div>
            <h5 class="font-bold text-slate-900 text-sm">${escHtml(item.title)}</h5>
            <p class="text-xs text-slate-600"><strong>Evidence:</strong> ${escHtml(item.evidence)}</p>
            <p class="text-xs text-slate-700"><strong>Do next:</strong> ${escHtml(item.action)}</p>
            <button type="button" onclick="openPrescriptiveTarget(${bedActionParams(item.tab,item.targetKind,item.targetId,item.roomName || '')})"
                class="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-700">
                ${escHtml(item.buttonLabel)} <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
            </button>
        </article>`).join('');
}

// Month keys for recorded timestamps use Manila time when a timezone is supplied.
// Pure YYYY-MM-DD due dates remain in their scheduled calendar month.
function hbAnalyticsMonthOf(value) {
    const raw=String(value||'').trim();
    if (!raw) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw.slice(0,7);
    if (raw.includes('T')) {
        const date=new Date(raw);
        if (!Number.isNaN(date.getTime())) {
            const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'2-digit'}).formatToParts(date);
            const get=k=>parts.find(part=>part.type===k)?.value;
            return `${get('year')}-${get('month')}`;
        }
    }
    const m=raw.slice(0,7);
    return /^\d{4}-(0[1-9]|1[0-2])$/.test(m)?m:'';
}
function hbAnalyticsSet(id,value) {
    const el=document.getElementById(id);
    if(el)el.textContent=String(value);
}
function hbAnalyticsEmpty(id,isEmpty) {
    document.getElementById(id)?.classList.toggle('hidden',!isEmpty);
}
function hbAnalyticsMoneyAxis(value) {
    const v=Number(value||0);
    return v>=1000000?`₱${(v/1000000).toFixed(v%1000000===0?0:1)}m`:
        v>=1000?`₱${(v/1000).toFixed(v%1000===0?0:1)}k`:`₱${v}`;
}
async function hbRefreshAnalyticsData() {
    const button=document.getElementById('hbAnalyticsRefresh');
    if(button?.disabled)return;
    if(button){button.disabled=true;button.setAttribute('aria-busy','true');}
    try {
        if(HomeboundStore.configured && activeOwner) {
            // Fetch owner data without marking any conversation as read.
            await Promise.all([loadOwnerInbox({skipOpen:true}),loadOwnerHolds(),loadOwnerRentData()]);
        }
        renderAnalytics();
        if(typeof renderHomeboundForecast==='function')renderHomeboundForecast();
    } catch(error) {
        console.warn('Analytics refresh failed:',error);
        showToast('Some analytics data could not be refreshed. Check your connection.','error');
    } finally {
        if(button){button.disabled=false;button.removeAttribute('aria-busy');}
    }
}

// A live 30-day scheduling snapshot, independent of the Analytics month filter.
// Expected dates come from saved ACTIVE tenancy records, not forecast guesses.
function renderAnalyticsUpcomingMoveouts(ownerListings) {
    const list=document.getElementById('hbAnalyticsMoveoutsList');
    if(!list)return;
    const today=currentPhilippineDate(); // YYYY-MM-DD in Asia/Manila.
    const cutoff=new Date(Date.parse(`${today}T00:00:00Z`)+30*86400000).toISOString().slice(0,10);
    const propertyNames=new Map((ownerListings||[]).map(d=>[
        String(d.id),String(d.title||'Untitled property')
    ]));
    const upcoming=tenantRecords.filter(t=>
        t.status==='Active' &&
        /^\d{4}-\d{2}-\d{2}$/.test(String(t.planned_end_date||'')) &&
        t.planned_end_date>=today && t.planned_end_date<=cutoff
    ).sort((a,b)=>a.planned_end_date.localeCompare(b.planned_end_date) ||
        String(a.tenant_name||'').localeCompare(String(b.tenant_name||'')));
    hbAnalyticsSet('hbAnalyticsMoveoutCount',upcoming.length);
    if(!upcoming.length){
        list.innerHTML='<p class="hb-moveouts-empty">No scheduled move-outs in the next 30 days.</p>';
        return;
    }
    list.innerHTML=upcoming.map(t=>{
        const property=propertyNames.get(String(t.listing_id))||'Former / unavailable listing';
        const room=String(t.room_name||'Room not recorded');
        const date=hbRentalFormatDate(t.planned_end_date);
        return `<div class="hb-moveout-row">
          <div class="hb-moveout-person">
            <strong>${escHtml(t.tenant_name||'Unnamed tenant')}</strong>
            <span>${escHtml(property)} · ${escHtml(room)}</span>
          </div>
          <div class="hb-moveout-date">
            <small>Expected</small>
            <time datetime="${escHtml(t.planned_end_date)}">${escHtml(date)}</time>
          </div>
        </div>`;
    }).join('');
}

function renderAnalytics() {
    const container=document.getElementById('tabContentAnalytics');
    if(!container)return;
    const period=homeboundAnalyticsMonths();
    const heading=document.getElementById('analyticsPeriod');
    if(heading){
        const label = period.mode === 'all' ? 'All data' : period.mode === 'range' ? 'Month range' : 'This month';
        heading.textContent=`Prepared ${new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',year:'numeric',month:'long',day:'numeric'}).format(new Date())}`+
            (period.valid ? ` · ${label}: ${period.months[0]?.label} – ${period.months.at(-1)?.label}` : ' · Invalid month range');
    }
    const listings=getOwnerListings();
    renderAnalyticsUpcomingMoveouts(listings);
    const chats=Array.isArray(ownerConversations)?ownerConversations:[];
    const holds=getOwnerHoldList();
    const payments=getPaymentViewRecords();
    const allSlots=listings.flatMap(d=>(d.rooms||[]).flatMap(r=>displayBedSlots(r)));
    const freeSlots=allSlots.filter(b=>b.status==='Available').length;
    const rows=document.getElementById('analyticsPropertyRows');
    reportCharts.forEach(c=>{try{c.destroy();}catch(_){}});reportCharts=[];
    if(!period.valid){
        if(rows)rows.innerHTML='<tr><td colspan="3" class="p-4 text-amber-700">Select a valid month range.</td></tr>';
        ['hbAnalyticsInquiriesTotal','hbAnalyticsPaidTotal'].forEach(id=>hbAnalyticsSet(id,'—'));
        return;
    }
    const inPeriod=value=>{const month=hbAnalyticsMonthOf(value);return Boolean(month&&month>=period.start&&month<=period.end);};
    // One conversation represents one inquiry; conversation creation time is
    // preferred. Older inbox rows without creation time use last activity.
    const datedChats=chats.filter(c=>inPeriod(c.created_at||c.createdAt||c.updated_at||c.updatedAt));
    const updatedFallback=datedChats.filter(c=>!c.created_at&&!c.createdAt).length;
    const datedHolds=holds.filter(h=>inPeriod(h.created_at||h.timestamp||h.visit_date||h.visitDate));
    const inquirySeries=period.months.map(m=>datedChats.filter(c=>
        hbAnalyticsMonthOf(c.created_at||c.createdAt||c.updated_at||c.updatedAt)===m.key).length);
    // All Data means the full recorded paid/unpaid history of CURRENT active
    // tenancies only, including older/future due months. Ended and manually
    // archived tenancies remain in Archive, not in these All Data rent totals.
    const currentTenantIds=homeboundAnalyticsCurrentTenantIds();
    const due=payments.filter(p=>inPeriod(p.dueDate) &&
        (period.mode!=='all'||currentTenantIds.has(String(p.tenantId))));
    const paid=due.filter(p=>Boolean(p.paidAt));
    const unpaid=due.filter(p=>!p.paidAt);
    const paidTotal=paid.reduce((n,p)=>n+Number(p.amount||0),0);
    const unpaidTotal=unpaid.reduce((n,p)=>n+Number(p.amount||0),0);
    const dueTotal=paidTotal+unpaidTotal;
    hbAnalyticsSet('hbAnalyticsInquiriesTotal',String(datedChats.length));
    const highInquiry=Math.max(0,...inquirySeries);
    const peakIndex=inquirySeries.findIndex(n=>n===highInquiry);
    hbAnalyticsSet('hbAnalyticsInquiriesInsight',datedChats.length
        ? `${highInquiry} in busiest month (${period.months[peakIndex]?.label})${updatedFallback ? ` · ${updatedFallback} dated by last activity` : ''}`
        : 'No student conversations in these months');
    const inquiryRows=document.getElementById('hbAnalyticsInquiriesRows');
    if(inquiryRows){
        const listingLookup=new Map(listings.map(d=>[String(d.id),String(d.title||'Untitled listing')]));
        const inquiryBreakdown=[];
        for(const m of period.months){
            const byProperty=new Map();
            for(const c of datedChats){
                if(hbAnalyticsMonthOf(c.created_at||c.createdAt||c.updated_at||c.updatedAt)!==m.key)continue;
                const id=String(c.listing_id||c.listingId||'');
                const name=listingLookup.get(id)||(id?'Former / unavailable listing':'Unlinked inquiry');
                byProperty.set(name,(byProperty.get(name)||0)+1);
            }
            if(!byProperty.size){inquiryBreakdown.push(`<tr><td>${escHtml(m.label)}</td><td>No inquiries recorded</td><td>0</td></tr>`);continue;}
            for(const [name,count] of [...byProperty].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])))
                inquiryBreakdown.push(`<tr><td>${escHtml(m.label)}</td><td>${escHtml(name)}</td><td>${count}</td></tr>`);
        }
        inquiryRows.innerHTML=inquiryBreakdown.join('');
    }
    hbAnalyticsEmpty('hbAnalyticsInquiryEmpty',datedChats.length===0);

    // Compare the same month's payment installments: paid vs not yet paid.
    // Attribution uses the linked tenancy's listing, never a guessed property.
    const tenantById=new Map(tenantRecords.map(t=>[String(t.id),t]));
    const amountsByListing=new Map();
    let unlinkedPaid=0,unlinkedUnpaid=0;
    for(const p of due){
        const tenant=tenantById.get(String(p.tenantId));
        const key=tenant?.listing_id!=null?String(tenant.listing_id):'';
        const amount=Number(p.amount||0);
        const safeAmount=Number.isFinite(amount)&&amount>0?amount:0;
        const isPaid=Boolean(p.paidAt);
        if(!key){if(isPaid)unlinkedPaid+=safeAmount;else unlinkedUnpaid+=safeAmount;continue;}
        const stat=amountsByListing.get(key)||{paid:0,unpaid:0};
        stat[isPaid?'paid':'unpaid']+=safeAmount;
        amountsByListing.set(key,stat);
    }
    const listedIds=new Set(listings.map(d=>String(d.id)));
    const unmatched=[...amountsByListing].filter(([key])=>!listedIds.has(key));
    const otherPaid=unlinkedPaid+unmatched.reduce((n,[,x])=>n+x.paid,0);
    const otherUnpaid=unlinkedUnpaid+unmatched.reduce((n,[,x])=>n+x.unpaid,0);
    const rentPropertyRows=listings.map(d=>({name:String(d.title||'Untitled listing'),
        ...(amountsByListing.get(String(d.id))||{paid:0,unpaid:0})}));
    if(otherPaid||otherUnpaid)rentPropertyRows.push({name:'Former / unlinked properties',paid:otherPaid,unpaid:otherUnpaid});
    // The headline is total rent due (paid + unpaid), NOT cash collected.
    // Detailed meanings and subtotals live in the expandable table below.
    hbAnalyticsSet('hbAnalyticsPaidTotal',formatPeso(dueTotal));
    const incomeRows=document.getElementById('hbAnalyticsIncomeRows');
    if(incomeRows)incomeRows.innerHTML=rentPropertyRows.length?rentPropertyRows.map(d=>
      `<tr><td>${escHtml(d.name)}</td><td>${escHtml(formatPeso(d.paid))}</td><td>${escHtml(formatPeso(d.unpaid))}</td></tr>`).join(''):
      '<tr><td colspan="3">No properties or rent installments available.</td></tr>';
    const incomeFoot=document.getElementById('hbAnalyticsIncomeFoot');
    if(incomeFoot)incomeFoot.innerHTML=`<tr><td>Total</td><td>${escHtml(formatPeso(paidTotal))}</td><td>${escHtml(formatPeso(unpaidTotal))}</td></tr>`;
    hbAnalyticsEmpty('hbAnalyticsPaidEmpty',dueTotal===0);

    // Property Performance is a CURRENT snapshot. We do not invent historic occupancy.
    let occupiedNow=0;
    if(rows)rows.innerHTML=listings.length?listings.map(d=>{
        const beds=(d.rooms||[]).flatMap(r=>displayBedSlots(r));
        const occupied=beds.filter(b=>b.status==='Occupied').length;
        occupiedNow+=occupied;
        const pct=beds.length?Math.round(occupied/beds.length*100):0;
        return `<tr>
            <td class="font-semibold text-slate-900">${escHtml(d.title||'Untitled listing')}</td>
            <td><strong>${occupied} / ${beds.length}</strong><div class="hb-perf-meter" role="progressbar" aria-label="${escHtml(d.title||'Property')} occupied beds" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div></td>
            <td>${escHtml(d.priceRangeStr||'Not recorded')}</td>
        </tr>`;
    }).join(''):'<tr><td colspan="3" class="p-4 text-slate-500">No properties have been added yet.</td></tr>';
    hbAnalyticsSet('hbAnalyticsPropertySummary',listings.length
        ? `${listings.length} propert${listings.length===1?'y':'ies'} · ${occupiedNow} / ${allSlots.length} occupied beds today`
        : 'Add properties to see current bed occupancy and advertised rents.');

    const notice=document.getElementById('analyticsChartNotice');
    if(!window.Chart){notice?.classList.remove('hidden');return;}
    notice?.classList.add('hidden');
    const commonOptions={responsive:true,maintainAspectRatio:false,animation:false,interaction:{mode:'index',intersect:false}};
    const bar=(id,labels,values,text,color,isCurrency=false,horizontal=false)=>{
        const element=document.getElementById(id);
        if(!element)return;
        const data={labels,datasets:[{label:text,data:values,backgroundColor:color,borderRadius:5,maxBarThickness:38}]};
        const chart=new Chart(element,{type:'bar',data,options:{...commonOptions,indexAxis:horizontal?'y':'x',
          plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>`${text}: ${isCurrency?formatPeso(ctx.parsed[horizontal?'x':'y']):ctx.parsed[horizontal?'x':'y']}`}}},
          scales:horizontal?{
            x:{beginAtZero:true,ticks:{callback:isCurrency?hbAnalyticsMoneyAxis:undefined,precision:isCurrency?undefined:0}},
            y:{ticks:{autoSkip:false,font:{size:10}}}
          }:{
            y:{beginAtZero:true,ticks:{callback:isCurrency?hbAnalyticsMoneyAxis:undefined,precision:isCurrency?undefined:0}},
            x:{ticks:{autoSkip:true,maxTicksLimit:8,maxRotation:0,font:{size:10}}}
          }}});
        reportCharts.push(chart);
    };
    bar('chartSeasonalInflux',period.months.map(m=>m.label),inquirySeries,'Conversations','#16a34a');
    // Paid and unpaid installments grouped by property for this reporting month/range.
    // All property values remain visible in the table directly below the chart.
    const ranking=[...rentPropertyRows].sort((a,b)=>(b.paid+b.unpaid)-(a.paid+a.unpaid)||a.name.localeCompare(b.name)).slice(0,12);
    const incomeBox=document.getElementById('chartIncomePerProperty')?.parentElement;
    if(incomeBox)incomeBox.style.height=`${Math.min(440,Math.max(180,ranking.length*34+40))}px`;
    const incomeNode=document.getElementById('chartIncomePerProperty');
    if(incomeNode){
        reportCharts.push(new Chart(incomeNode,{
            type:'bar',
            data:{labels:ranking.map(r=>r.name.length>28?r.name.slice(0,26)+'…':r.name),datasets:[
                {label:'Paid',data:ranking.map(r=>r.paid),backgroundColor:'#16a34a',borderRadius:3,maxBarThickness:26},
                {label:'Unpaid',data:ranking.map(r=>r.unpaid),backgroundColor:'#f59e0b',borderRadius:3,maxBarThickness:26}
            ]},
            options:{...commonOptions,indexAxis:'y',plugins:{legend:{display:false},
                tooltip:{callbacks:{label:ctx=>`${ctx.dataset.label}: ${formatPeso(ctx.parsed.x)}`}}},
                scales:{x:{stacked:true,beginAtZero:true,ticks:{callback:hbAnalyticsMoneyAxis}},
                    y:{stacked:true,ticks:{autoSkip:false,font:{size:10}}}}}
        }));
    }
}

/* ==========================================================================
   UTILITY & TOAST SYSTEM
   ========================================================================== */

function closeModal(modalId) {
    document.getElementById(modalId).classList.add('hidden');
    if (modalId === 'hbCalendarOwnerModal') hbOwnerCalendarReturn = null;
    // Closing/saving/cancelling a form ends its Back navigation context.
    if (hbOwnerManagementReturn?.modal === modalId) {
        hbOwnerManagementReturn = null;
        syncOwnerManagementBackButtons();
    }
}

function showToast(msg, type = 'info') {
    const container = document.getElementById('toastContainer');
    const toast = document.createElement('div');
    let bgColor = 'bg-slate-900 text-white';
    if (type === 'success') bgColor = 'bg-brand-600 text-white shadow-brand-600/30';
    if (type === 'error') bgColor = 'bg-rose-600 text-white';
    toast.className = `${bgColor} px-4 py-3 rounded-xl shadow-xl text-xs font-semibold flex items-center space-x-2 transition-all transform duration-300 pointer-events-auto max-w-sm`;
    const icon = document.createElement('i');
    icon.className = 'fa-solid fa-circle-info text-sm';
    const span = document.createElement('span');
    span.textContent = String(msg);
    toast.append(icon, span);
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 300);
    }, 4000);
}