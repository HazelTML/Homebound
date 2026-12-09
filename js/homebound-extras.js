/* Homebound additions: clearly separated from existing visits, chat and rental logic.
 * In live mode, announcements/reservations are persisted by the accompanying SQL migration.
 * Anonymous student records are accessed using random, private tokens; no public tenancy data is exposed.
 */
let hbGeocodeTimer = null;
let hbGeocodeRequest = 0;
let hbCampusPoint = null;
let hbStudentSearchPoint = null;
const hbPlaceTimers = new Map();
const hbPlaceRequests = new Map();
let hbCurrentAdvanceRoom = null;
let hbAdvanceOwnerRecords = [];
let hbDemoAdvance = [];
let hbDemoAnnouncements = [];
let hbForecastChart = null;
const HB_ADVANCE_KEY = 'homebound-advance-requests-v1';
// Reservation state colors: orange = pending, red = declined, green = approved.
function hbReservationColors(status) {
    if (['Approved','Fulfilled'].includes(status)) return {bg:'#f0fdf4', border:'#86efac', text:'#166534', className:'text-green-700 bg-green-50 border-green-200'};
    if (['Declined','Cancelled'].includes(status)) return {bg:'#fff1f2', border:'#fda4af', text:'#be123c', className:'text-rose-700 bg-rose-50 border-rose-200'};
    return {bg:'#fffbeb', border:'#fcd34d', text:'#92400e', className:'text-amber-800 bg-amber-50 border-amber-200'};
}
const HB_DEMO_ADVANCE_HISTORY_KEY = 'homebound-demo-advance-records-v1';
function hbLoadDemoAdvance() {
    if (HomeboundStore.configured) return [];
    try {const list=JSON.parse(localStorage.getItem(HB_DEMO_ADVANCE_HISTORY_KEY)||'[]');return Array.isArray(list)?list:[];}
    catch (_){return [];}
}
function hbSaveDemoAdvance() {
    if (HomeboundStore.configured) return;
    try {localStorage.setItem(HB_DEMO_ADVANCE_HISTORY_KEY,JSON.stringify(hbDemoAdvance));}
    catch(e){console.warn('Could not persist preview reservation history:',e);}
}
const HB_GEOCODE_URL = 'https://photon.komoot.io/api/';

function initializeHomeboundExtras() {
    hbDemoAdvance = hbLoadDemoAdvance();
    hbInstallStudentFormBackIcons();
    // A private tenant updates link may be opened without landlord authentication.
    const token = new URLSearchParams(location.search).get('tenant-updates');
    if (token && /^[0-9a-f-]{36}$/i.test(token)) {
        document.getElementById('tenantUpdatesView')?.classList.remove('hidden');
        loadTenantUpdates();
    }
    const preferred = document.getElementById('roomPreferredMoveIn');
    if (preferred) preferred.min = localDateISO(new Date());
    loadPublicAnnouncements();
    window.addEventListener('focus',loadPublicAnnouncements);
    setInterval(()=>{if(currentPortal==='student')loadPublicAnnouncements();},45000);
    refreshStudentAdvanceStatuses();
    setInterval(refreshStudentAdvanceStatuses, 30000);
    document.getElementById('holdVisitTime')?.addEventListener('input', syncHourlyVisitSlotStyles);
    setInterval(() => { if (!document.getElementById('modalPreHoldForm')?.classList.contains('hidden')) void refreshVisitSlotAvailability(); }, 12000);
}

// An icon-only Back control belongs only on these two nested STUDENT forms.
// The existing X still closes normally; Back returns to the selected room.
function hbInstallStudentFormBackIcons() {
    const forms = ['modalPreHoldForm', 'modalAdvanceReservation'];
    for (const modalId of forms) {
        const modal = document.getElementById(modalId);
        if (!modal || modal.querySelector(`[data-hb-student-form-back="${modalId}"]`)) continue;

        // Reuse the existing header X button's classes and icon sizing.
        const closeButton = modal.querySelector(`button[onclick="closeModal('${modalId}')"]`);
        if (!closeButton) continue;
        const closeIcon = closeButton.querySelector('i');
        const back = document.createElement('button');
        back.type = 'button';
        back.dataset.hbStudentFormBack = modalId;
        back.className = closeButton.className;
        back.setAttribute('aria-label', 'Return to room preview');
        back.title = 'Return to room preview';
        const arrow = document.createElement('i');
        arrow.className = closeIcon
            ? closeIcon.className.replace(/\bfa-xmark\b/, 'fa-arrow-left')
            : 'fa-solid fa-arrow-left';
        arrow.setAttribute('aria-hidden', 'true');
        back.append(arrow);
        back.addEventListener('click', () => hbBackToStudentRoom(modalId));

        // Keep Back and X adjacent, without moving or changing the form itself.
        const controls = document.createElement('div');
        controls.className = 'ml-auto flex shrink-0 items-center gap-3';
        closeButton.before(controls);
        controls.append(back, closeButton);
    }
}

function hbBackToStudentRoom(modalId) {
    const form = document.getElementById(modalId);
    if (!form || form.classList.contains('hidden')) return;
    closeModal(modalId);

    // Preserve the property and room selected before opening the form.
    if (typeof activeDormViewing !== 'undefined' && activeDormViewing) {
        const viewer = document.getElementById('modalBedspaceViewer');
        if (!viewer) return;
        renderRoomDetails();
        renderRoomSelectorList();
        viewer.classList.remove('hidden');
    }
}

// Photon is a demo/public autocomplete endpoint. Keep typed addresses editable and
// replace it with a managed geocoding provider for a high-traffic deployment.
async function hbSearchPlaces(query) {
    const endpoint = new URL(HB_GEOCODE_URL);
    endpoint.searchParams.set('q', query);
    endpoint.searchParams.set('limit','5');
    endpoint.searchParams.set('lat','16.4023');
    endpoint.searchParams.set('lon','120.5960');
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),3000);
    let response;
    try {response=await fetch(endpoint.toString(),{headers:{'Accept':'application/json'},signal:controller.signal});}
    finally{clearTimeout(timeout);}
    if (!response.ok) throw new Error('Address suggestions temporarily unavailable');
    const json = await response.json();
    return (json.features || []).filter(f => f.geometry?.coordinates?.length >= 2 && f.properties?.countrycode === 'PH')
        .map(f => {
            const p=f.properties;
            const title=[p.name,p.street,p.city || p.county,p.state].filter(Boolean).filter((part,i,arr)=>arr.indexOf(part)===i).join(', ');
            return {label:title || 'Place',lat:Number(f.geometry.coordinates[1]),lng:Number(f.geometry.coordinates[0])};
        }).filter(p=>Number.isFinite(p.lat) && Number.isFinite(p.lng));
}
const HB_LOCATION_FALLBACK = ['Irisan, Baguio City','Session Road, Baguio City','Burnham Park, Baguio City',
    'Camp 7, Baguio City','Loakan, Baguio City','Bakakeng, Baguio City','Aurora Hill, Baguio City',
    'University of Baguio, Baguio City','Saint Louis University, Baguio City'];
function hbQueuePlaceSearch(query, containerId, onSelect) {
    clearTimeout(hbPlaceTimers.get(containerId));
    const parent=document.getElementById(containerId);if(!parent)return;
    const needle=String(query||'').trim();
    const request=(hbPlaceRequests.get(containerId)||0)+1;
    hbPlaceRequests.set(containerId,request);
    parent.replaceChildren();
    if(needle.length<2) {parent.classList.add('hidden');return;}
    const local=HB_LOCATION_FALLBACK.filter(x=>x.toLowerCase().includes(needle.toLowerCase()))
        .slice(0,5).map(label=>({label,lat:null,lng:null}));
    const render=(results)=>{
        if(request!==hbPlaceRequests.get(containerId))return;
        parent.replaceChildren();
        for(const place of results) {
            const button=document.createElement('button');button.type='button';
            button.textContent=place.label;button.className='location-option';
            button.addEventListener('click',()=>{parent.classList.add('hidden');onSelect(place);});
            parent.append(button);
        }
        if(!results.length){const p=document.createElement('p');p.className='text-xs text-slate-500 p-2';
            p.textContent='No suggestions yet. You can still type any address.';parent.append(p);}
        parent.classList.remove('hidden');
    };
    // Show offline Baguio suggestions immediately; do not make typing depend on an external API.
    render(local);
    if(needle.length<3)return;
    const timer=setTimeout(async()=>{
        try {
            const online=await hbSearchPlaces(needle);
            if(request!==hbPlaceRequests.get(containerId))return;
            const extras=local.filter(item=>!online.some(p=>p.label.toLowerCase().includes(item.label.toLowerCase())));
            render([...online,...extras].slice(0,7));
        }catch(_){ /* Keep the already displayed offline suggestions. */ }
    },650);
    hbPlaceTimers.set(containerId,timer);
}
function queueStudentLocationSuggestions(value) {
    const input=document.getElementById('filterLocation');
    if(!input)return;
    hbStudentSearchPoint=null;
    hbQueuePlaceSearch(value,'studentLocationSuggestions',place=>{
        input.value=place.label;
        if(Number.isFinite(place.lat)&&Number.isFinite(place.lng)) {
            hbStudentSearchPoint={lat:place.lat,lng:place.lng};
            if(window.leafletMap?.setView)window.leafletMap.setView([place.lat,place.lng],14);
        }
        applyFilters();
    });
}
function queueListingAddressSuggestions(text) {
    hbQueuePlaceSearch(text,'listingAddressSuggestions', place=>{
        document.getElementById('listingLocation').value=place.label;
        if(Number.isFinite(place.lat)&&Number.isFinite(place.lng)){
            setListingPin(place.lat,place.lng);
            initializeListingPinMap();
            listingPinMap?.setView([place.lat,place.lng],16);
        }
    });
}
// Coordinates of frequently requested Baguio destinations, sourced from OpenStreetMap.
// This local list keeps campus distance search usable if Photon is blocked or unavailable.
// Labels are approximate points on the grounds, not pedestrian entrances.
const HB_CAMPUS_LANDMARKS = [
    {label:'University of Baguio, Baguio City',lat:16.41553,lng:120.59768,aliases:['ub','university of baguio']},
    {label:'Saint Louis University - Main Campus, Baguio City',lat:16.41802,lng:120.59795,aliases:['slu','saint louis university','st louis university','slu main']},
    {label:'University of the Cordilleras, Baguio City',lat:16.40857,lng:120.59774,aliases:['uc','university of the cordilleras']},
    {label:'SM City Baguio',lat:16.40779,lng:120.59945,aliases:['sm baguio','sm city']},
    {label:'Burnham Park, Baguio City',lat:16.40800,lng:120.59477,aliases:['burnham','burnham park']},
    {label:'Baguio Cathedral',lat:16.41273,lng:120.59853,aliases:['cathedral','our lady of the atonement']},
    {label:'Baguio City Hall',lat:16.41381,lng:120.59135,aliases:['city hall','baguio city hall']}
];
function hbNormalizeCampusTerm(value) {
    return String(value||'').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
        .replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');
}
// Kept separate from general place search: general search suggestions may not have coordinates.
function queueCampusSuggestions(text) {
    const input=document.getElementById('campusDestination');
    const parent=document.getElementById('campusResults');
    const output=document.getElementById('campusDistanceResult');
    if(!input || !parent || !output) return;
    const raw=String(text||'').trim();
    const needle=hbNormalizeCampusTerm(raw);
    const timerKey='campusResults';
    clearTimeout(hbPlaceTimers.get(timerKey));
    const request=(hbPlaceRequests.get(timerKey)||0)+1;
    hbPlaceRequests.set(timerKey,request);
    hbCampusPoint=null;
    parent.replaceChildren();
    if(needle.length<2){
        parent.classList.add('hidden');
        output.textContent='Type a campus or landmark to see nearby suggestions.';
        return;
    }
    output.textContent='Choose a destination from the suggestions to estimate straight-line distance.';
    const local=HB_CAMPUS_LANDMARKS.filter(place=>{
        const terms=[place.label,...(place.aliases||[])].map(hbNormalizeCampusTerm);
        return terms.some(term=>term.includes(needle) || (needle.length>=3 && needle.includes(term)));
    });
    const selectPlace=place=>{
        if(request!==hbPlaceRequests.get(timerKey))return;
        input.value=place.label;
        hbCampusPoint={label:place.label,lat:Number(place.lat),lng:Number(place.lng)};
        parent.replaceChildren();parent.classList.add('hidden');
        updateCampusDistance();
    };
    const render=places=>{
        if(request!==hbPlaceRequests.get(timerKey))return;
        parent.replaceChildren();
        const seen=new Set();
        for(const place of places){
            if(!Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lng)))continue;
            const key=hbNormalizeCampusTerm(place.label);
            if(seen.has(key))continue;
            seen.add(key);
            const button=document.createElement('button');
            button.type='button';button.className='location-option';button.textContent=place.label;
            button.addEventListener('click',()=>selectPlace(place));
            parent.append(button);
            if(seen.size>=7)break;
        }
        if(!seen.size){
            const status=document.createElement('p');
            status.className='text-xs text-slate-500 p-2';
            status.textContent='No matching destination yet. Try a more specific campus or landmark name.';
            parent.append(status);
        }
        parent.classList.remove('hidden');
    };
    // Reliable offline campus suggestions appear instantly; the online results are optional.
    render(local);
    // A full exact landmark name can produce a result even without an extra click.
    const exact=local.find(place=>[place.label,...(place.aliases||[])]
        .map(hbNormalizeCampusTerm).some(term=>term===needle));
    if(exact){hbCampusPoint={label:exact.label,lat:exact.lat,lng:exact.lng};updateCampusDistance();}
    if(needle.length<3)return;
    const timer=setTimeout(async()=>{
        try{
            // Search what the student actually typed. Appending ', Baguio' used to
            // prevent the built-in fallback from matching its own landmark labels.
            const results=await hbSearchPlaces(raw);
            if(request!==hbPlaceRequests.get(timerKey))return;
            // Nearby Philippine results only: prevent unrelated places abroad or far away.
            const nearby=results.filter(place=>
                Number.isFinite(place.lat)&&Number.isFinite(place.lng)&&
                hbStraightLineKm({lat:16.4123,lng:120.5960},place)<=22);
            render([...local,...nearby]);
        }catch(_){/* Already-rendered offline destinations remain selectable. */}
    },700);
    hbPlaceTimers.set(timerKey,timer);
}
function hbStraightLineKm(a,b) {
    const rad=n=>n*Math.PI/180;
    const R=6371, dLat=rad(b.lat-a.lat), dLon=rad(b.lng-a.lng);
    const h=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLon/2)**2;
    return 2*R*Math.asin(Math.min(1,Math.sqrt(h)));
}
function updateCampusDistance() {
    const output=document.getElementById('campusDistanceResult');
    const dorm=typeof activeDormViewing!=='undefined' ? activeDormViewing : null;
    if(!output)return;
    if(!hbCampusPoint || !Number.isFinite(hbCampusPoint.lat) || !Number.isFinite(hbCampusPoint.lng)){
        output.textContent='Select a campus or landmark from the suggestions.';
        return;
    }
    // Supabase/JSON imports may store coordinates as numeric strings.
    const lat=dorm?.lat==null || dorm.lat==='' ? NaN : Number(dorm.lat);
    const lng=dorm?.lng==null || dorm.lng==='' ? NaN : Number(dorm.lng);
    if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180){
        output.textContent='Distance unavailable: this listing does not have a valid map pin. Ask the landlord to set its exact location.';
        return;
    }
    const km=hbStraightLineKm({lat,lng},hbCampusPoint);
    output.textContent=`Approximately ${km<0.1?Math.round(km*1000)+' m':km.toFixed(2)+' km'} straight-line distance to ${hbCampusPoint.label}. Walking distance and time may differ due to roads and Baguio terrain.`;
}
function updateRoomMoveInHint() {
    const input=document.getElementById('roomPreferredMoveIn'),out=document.getElementById('roomMoveInHint');
    const room=activeDormViewing?.rooms[selectedRoomIndex];
    if(!input||!out||!room)return;
    input.min=localDateISO(new Date());
    const date=input.value;
    if(!date){out.textContent='Future vacancies are based on the owner’s expected move-out date.';return;}
    const open=displayBedSlots(room).some(b=>b.status==='Available'&&!b.reservedFor);
    const later=displayBedSlots(room).some(b=>b.status==='Occupied'&&b.availableFrom&&b.availableFrom<date&&!b.reservedFor);
    out.textContent=open?'At least one bed is currently available.':later?'An occupied bed may become available by your chosen date. You can request it below.':
        'No bed is currently published as available for that date.';
}
// Only confirmed visits block a property-wide hour. Personal data is never exposed.
let hbBookedVisitSlots = new Set();
let hbVisitSlotRequestSerial = 0;
let hbVisitSlotRefreshing = false;

async function refreshVisitSlotAvailability() {
    const box = document.getElementById('hourVisitSlots');
    const date = document.getElementById('holdVisitDate')?.value;
    const propertyId = activeDormViewing?.id;
    if (!box || !date || !propertyId) return;
    const current = ++hbVisitSlotRequestSerial;
    hbVisitSlotRefreshing = true;
    let succeeded = false;
    box.setAttribute('aria-busy', 'true');
    const status = document.getElementById('hourVisitSlotStatus');
    if (status) status.textContent = 'Checking available visitation hours…';
    syncHourlyVisitSlotStyles();
    try {
        let booked;
        if (HomeboundStore.configured) {
            booked = await HomeboundStore.bookedVisitSlots(propertyId, date);
        } else {
            booked = (typeof visitationsList !== 'undefined' ? visitationsList : [])
                .filter(h => (h.dormId || h.listing_id) === propertyId &&
                    (h.visitDate || h.visit_date) === date && h.status === 'Confirmed Visit')
                .map(h => String(h.visitTime || h.visit_time || '').slice(0,5));
        }
        if (current !== hbVisitSlotRequestSerial || date !== document.getElementById('holdVisitDate')?.value || propertyId !== activeDormViewing?.id) return;
        hbBookedVisitSlots = new Set(booked);
        const time = document.getElementById('holdVisitTime');
        if (hbBookedVisitSlots.has(time?.value)) time.value = '';
        succeeded = true;
        if (status) status.textContent = 'Booked hours are disabled. They reopen when the owner marks the visit completed.';
    } catch (err) {
        if (current !== hbVisitSlotRequestSerial) return;
        hbBookedVisitSlots = new Set();
        if (status) status.textContent = 'Could not check the schedule. Please try again.';
        console.warn('Visitation availability could not be loaded:', err);
        // Do not advertise unverified times as available.
        return;
    } finally {
        if (current === hbVisitSlotRequestSerial) {
            hbVisitSlotRefreshing = !succeeded;
            if (succeeded) box.removeAttribute('aria-busy');
            syncHourlyVisitSlotStyles();
        }
    }
}
function renderHourlyVisitSlots() {
    const box = document.getElementById('hourVisitSlots');
    if (!box) return;
    const date = document.getElementById('holdVisitDate');
    if (date && !date.dataset.slotRefreshBound) {
        date.addEventListener('change', () => { document.getElementById('holdVisitTime').value = ''; void refreshVisitSlotAvailability(); });
        date.dataset.slotRefreshBound = '1';
    }
    box.innerHTML = Array.from({length:12}, (_, i) => {
        const start = i + 8;
        const val = `${String(start).padStart(2,'0')}:00`;
        const label = `${start===12?12:start>12?start-12:start}:00 ${start>=12?'PM':'AM'}–${start+1===12?12:start+1>12?start+1-12:start+1}:00 ${start+1>=12?'PM':'AM'}`;
        return `<button type="button" data-visit-start="${val}" onclick="chooseHourlyVisitSlot('${val}')" class="hour-slot" aria-pressed="false">${label}</button>`;
    }).join('');
    let status = document.getElementById('hourVisitSlotStatus');
    if (!status) {
        status = document.createElement('p');
        status.id = 'hourVisitSlotStatus';
        status.className = 'text-xs text-slate-500 mt-2';
        status.setAttribute('role', 'status');
        box.after(status);
    }
    hbBookedVisitSlots = new Set();
    hbVisitSlotRefreshing = true;
    syncHourlyVisitSlotStyles();
    void refreshVisitSlotAvailability();
}
function chooseHourlyVisitSlot(value) {
    if (hbVisitSlotRefreshing || hbBookedVisitSlots.has(value)) return;
    document.getElementById('holdVisitTime').value = value;
    syncHourlyVisitSlotStyles();
}
function syncHourlyVisitSlotStyles() {
    const selected = document.getElementById('holdVisitTime')?.value;
    document.querySelectorAll('[data-visit-start]').forEach(button => {
        const booked = hbBookedVisitSlots.has(button.dataset.visitStart);
        const disabled = booked || hbVisitSlotRefreshing;
        const active = !disabled && button.dataset.visitStart === selected;
        button.disabled = disabled;
        button.classList.toggle('selected', active);
        button.classList.toggle('opacity-45', disabled);
        button.classList.toggle('cursor-not-allowed', disabled);
        button.setAttribute('aria-pressed', String(active));
        button.setAttribute('aria-label', `${button.textContent} — ${booked ? 'Booked' : hbVisitSlotRefreshing ? 'Checking availability' : 'Available'}`);
        button.title = booked ? 'Already booked for a confirmed visit' : (hbVisitSlotRefreshing ? 'Checking availability' : 'Available');
        let tag = button.querySelector('.visit-slot-booked');
        if (booked && !tag) {
            tag = document.createElement('span');
            tag.className = 'visit-slot-booked block text-[10px]';
            tag.textContent = 'Booked';
            button.appendChild(tag);
        } else if (!booked && tag) tag.remove();
    });
}

// Public expected availability exposes only a date, not private tenant data.
function nextExpectedAvailability(dorm,room) {
    const today=localDateISO(new Date());
    const dates=displayBedSlots(room).filter(b=>b.status==='Occupied' && !b.reservedFor && /^\d{4}-\d{2}-\d{2}$/.test(b.availableFrom||'') && b.availableFrom>=today)
        .map(b=>b.availableFrom).sort();
    return dates[0] || null;
}
function roomAvailableOnDate(dorm,room,moveIn) {
    if (!moveIn) return true;
    if (displayBedSlots(room).some(b=>b.status==='Available' && !b.reservedFor)) return true;
    return displayBedSlots(room).some(b=>b.status==='Occupied' && !b.reservedFor && b.availableFrom && b.availableFrom<moveIn);
}
function showExpectedBedAvailability(room) {
    const box=document.getElementById('roomExpectedAvailability');if(!box)return;
    const date=nextExpectedAvailability(activeDormViewing,room);
    const reserved=displayBedSlots(room).filter(b=>b.reservedFor).map(b=>b.reservedFor).sort()[0];
    box.textContent=reserved?`A bed has an approved advance reservation for ${reserved}.`:
        date?`Upcoming vacancy expected after ${date} (subject to confirmation).`:
            'No future vacancy date published for this room.';
    updateCampusDistance();
}

function openAdvanceReservationForm() {
    const dorm=activeDormViewing,room=dorm?.rooms[selectedRoomIndex];
    if(!dorm || !room) return;
    hbCurrentAdvanceRoom={listingId:dorm.id,roomName:room.name};
    document.getElementById('advanceReservationRoom').textContent=`${dorm.title} • ${room.name}`;
    const beds=displayBedSlots(room).filter(b=>b.status!=='Unavailable');
    const select=document.getElementById('advanceBedSlot');
    select.replaceChildren(...beds.map(b=>new Option(b.id.replace('bed-','Bed '),b.id)));
    if(!beds.length){showToast('No reservable beds in this room.','error');return;}
    select.onchange=()=>hbCalSelectBed(select.value);
    document.getElementById('advanceReservationHint').textContent='Owner approval is required.';
    document.getElementById('modalAdvanceReservation').classList.remove('hidden');
    hbCalOpenStudent(dorm.id,room.name,select.value);
}
async function submitAdvanceReservation(event) {
    event.preventDefault();
    const listing=dormsData.find(d=>d.id===hbCurrentAdvanceRoom?.listingId);
    const room=listing?.rooms.find(r=>r.name===hbCurrentAdvanceRoom?.roomName);
    const bed=displayBedSlots(room).find(b=>b.id===document.getElementById('advanceBedSlot').value);
    if(!listing||!room||!bed)return;
    const btn=event.target.querySelector('[type=submit]');btn.disabled=true;
    try {
        await hbCalValidateSelection();
        let chat={};try{chat=JSON.parse(localStorage.getItem('homebound-chat-'+listing.id)||'{}')||{};}catch(_){}
        const payload={listingId:listing.id,roomName:room.name,bedSlot:bed.id,
          moveIn:hbCalendarState.start,moveOut:hbCalendarState.end,
          studentName:document.getElementById('advanceName').value.trim(),
          phone:document.getElementById('advancePhone').value.trim(),
          email:document.getElementById('advanceEmail').value.trim(),token:crypto.randomUUID(),
          chatToken:chat.token||crypto.randomUUID(),conversationId:chat.id||null};
        const result=HomeboundStore.configured ? await HomeboundStore.createAdvanceReservation(payload)
          : {id:crypto.randomUUID(),status:'Pending'};
        let records=[];try{records=JSON.parse(localStorage.getItem(HB_ADVANCE_KEY)||'[]');}catch(_){}
        if(result.conversationId){
          localStorage.setItem('homebound-chat-'+listing.id,JSON.stringify({
             id:result.conversationId,token:payload.chatToken,seenOwnerIds:chat.seenOwnerIds||[]
          }));
        }
        records.push({id:result.id,token:payload.token,listingId:listing.id,title:listing.title,createdAt:new Date().toISOString(),
            conversationId:result.conversationId||null,
            roomName:room.name,bedSlot:bed.id,moveIn:payload.moveIn,moveOut:payload.moveOut,status:'Pending',
            statusChangedAt:new Date().toISOString()});
        if(!HomeboundStore.configured){
          let conversation=demoConversations.find(c=>c.id===payload.conversationId);
          if(!conversation){conversation={id:crypto.randomUUID(),listingId:listing.id,updatedAt:new Date().toISOString(),messages:[]};demoConversations.unshift(conversation);}
          conversation.messages.push({id:crypto.randomUUID(),sender:'student',body:`Advance reservation requested: ${room.name}, ${bed.id} (move-in ${payload.moveIn}, move-out ${payload.moveOut}).`,created_at:new Date().toISOString()});
          const rec=records[records.length-1];rec.conversationId=conversation.id;
          localStorage.setItem('homebound-chat-'+listing.id,JSON.stringify({id:conversation.id,token:payload.chatToken,seenOwnerIds:[]}));
          hbDemoAdvance.push({...payload,id:result.id,conversationId:conversation.id,status:'Pending',
            createdAt:new Date().toISOString(),statusChangedAt:new Date().toISOString()});
          hbSaveDemoAdvance();
          saveDemoConversations();
        }
        localStorage.setItem(HB_ADVANCE_KEY,JSON.stringify(records.slice(-30)));
        closeModal('modalAdvanceReservation');
        // Show an explicit success confirmation; submission is not an approved booking.
        document.getElementById('hbReservationSentModal')?.classList.remove('hidden');
        if(typeof pollStudentInbox==='function')pollStudentInbox();
        refreshStudentAdvanceStatuses();
    }catch(err){showToast(`Advance reservation could not be sent: ${err.message}`,'error');}
    finally{btn.disabled=false;}
}
// Private, browser-scoped advance request status cards inside the corresponding
// student conversation. No reservation details are exposed to other students.
let hbStudentAdvanceRecords = [];
// Use the status-decision time, not the original request time, for a review outcome.
// This lets new student/owner chat messages appear *after* older reservation notices.
function hbAdvanceNoticeTime(record) {
    const raw = record.statusChangedAt || record.status_changed_at ||
        (record.status === 'Pending' && record.acceptedOfferAt ? record.acceptedOfferAt : null) ||
        record.createdAt || record.created_at || null;
    const ms = raw ? Date.parse(raw) : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
function renderAdvanceChatStatuses() {
    const box=document.getElementById('liveChatMessages');
    if(!box) return;
    box.querySelectorAll('[data-hb-advance-notice]').forEach(node=>node.remove());
    if (!studentChatListingId || document.getElementById('liveChatDrawer')?.classList.contains('hidden')) return;
    const relevant=hbStudentAdvanceRecords.filter(r=>r.listingId===studentChatListingId);
    if(relevant.length && box.children.length===1 && box.firstElementChild?.tagName==='P') {
        // The empty-chat hint should not be shown above an existing status notification.
        box.firstElementChild.remove();
    }
    for(const record of relevant.slice(-8)) {
        const card=document.createElement('div');
        card.dataset.hbAdvanceNotice='true';
        card.className='hb-advance-chat-card';
        const colors=hbReservationColors(record.status||'Pending');
        card.style.backgroundColor=colors.bg;card.style.borderColor=colors.border;
        const heading=document.createElement('strong');
        heading.className='block text-xs';heading.style.color=colors.text;
        heading.textContent=`Advance reservation · ${record.status || 'Pending'}`;
        const details=document.createElement('p');
        details.className='text-xs text-slate-600 mt-1';
        details.textContent=`${record.roomName}${record.moveIn ? ' · Move-in: '+record.moveIn+' · Move-out: '+(record.moveOut||'date not recorded') : ''}`;
        const context=document.createElement('p');
        context.className='text-[11px] text-slate-500 mt-1';
        context.textContent=record.status==='Approved' ? (record.activated ? 'Rental started. Payment tracking is active.' : 'Approved. Rent starts when your scheduled tenancy activates.')
            : record.status==='Alternative Offered' ? `Owner offers ${record.offeredStart} to ${record.offeredEnd} checkout.${record.offerMessage?' '+record.offerMessage:''}`
            : record.status==='Declined' ? 'Request declined. You can message the owner for other dates.'
            : record.status==='Fulfilled' ? 'Your scheduled rental has started.'
            : record.status==='Pending' && record.acceptedOfferAt ? 'You accepted the offered dates. Awaiting the landlord’s final approval or decline.'
            : 'Awaiting owner review.';
        if(record.status==='Alternative Offered') {
          const actions=document.createElement('div');actions.className='flex gap-2 mt-2';
          for(const [accept,label] of [[true,'Accept dates'],[false,'Decline offer']]){
            const button=document.createElement('button');button.type='button';button.textContent=label;
            button.className='text-xs font-semibold px-3 py-1.5 rounded-lg border border-brand-300 hover:bg-brand-50';
            button.addEventListener('click',()=>respondAdvanceOffer(record.id,accept));actions.append(button);
          }
          card.append(actions);
        }
        card.append(heading,details,context);
        const eventAt=hbAdvanceNoticeTime(record);
        if(eventAt) {
            card.dataset.hbTimelineTime=eventAt;
            const time=document.createElement('time');
            time.dateTime=eventAt;
            time.className='block mt-2 text-[10px] text-slate-500';
            const initial = (record.status||'Pending')==='Pending' && !record.acceptedOfferAt;
            time.textContent=`${initial ? 'Requested' : 'Updated'} ${hbChatTimestamp(eventAt)}`;
            card.append(time);
        }
        box.append(card);
    }
    // The normal chat bubbles already contain <time datetime="..."> elements.
    // Sort both kinds of children together rather than pinning notices to the bottom.
    // Stable ties preserve the existing message/notification order.
    const ordered=[...box.children].map((node,index)=>{
        const raw=node.dataset.hbTimelineTime || node.querySelector('time[datetime]')?.dateTime || '';
        const parsed=raw ? Date.parse(raw) : NaN;
        return {node,index,time:Number.isFinite(parsed)?parsed:Number.NEGATIVE_INFINITY};
    }).sort((a,b)=>a.time-b.time || a.index-b.index);
    box.replaceChildren(...ordered.map(entry=>entry.node));
    if(relevant.length) box.scrollTop=box.scrollHeight;
}
async function refreshStudentAdvanceStatuses() {
    let records=[];
    try {records=JSON.parse(localStorage.getItem(HB_ADVANCE_KEY)||'[]');} catch(_) {}
    if(!Array.isArray(records)) records=[];
    for(const r of records) {
        if(!r?.id || !r?.token) continue;
        try {
            const data=HomeboundStore.configured ? await HomeboundStore.getAdvanceStatus(r.id,r.token)
                : hbDemoAdvance.find(p=>p.id===r.id);
            if(data?.status){
              const changed = Boolean(r.status && r.status !== data.status);
              r.status=data.status;r.offeredStart=data.offered_start||data.offeredStart||null;r.offeredEnd=data.offered_end||data.offeredEnd||null;
              r.offerMessage=data.offer_message||data.offerMessage||'';r.acceptedOfferAt=data.student_accepted_offer_at||data.acceptedOfferAt||null;r.activated=Boolean(data.activated||data.activated_tenancy_id);
              if(data.move_in_date)r.moveIn=data.move_in_date;
              if(data.move_out_date)r.moveOut=data.move_out_date;
              if(data.conversation_id)r.conversationId=data.conversation_id;
              if(!r.createdAt && data.created_at)r.createdAt=data.created_at;
              // Live Supabase returns the exact decision time after the migration.
              // Demo/older setups use the first observed change, never each poll time.
              r.statusChangedAt=data.status_changed_at||data.statusChangedAt||
                (changed ? new Date().toISOString() : r.statusChangedAt||r.createdAt||null);
            }
        }catch(err){ console.warn('Advance request status temporarily unavailable',err.message); }
    }
    // Older browser records predate listingId; recover it from the saved title.
    for(const r of records) {
        if(!r.listingId && r.title) r.listingId=dormsData.find(d=>d.title===r.title)?.id||null;
    }
    hbStudentAdvanceRecords=records.slice(-30);
    localStorage.setItem(HB_ADVANCE_KEY,JSON.stringify(hbStudentAdvanceRecords));
    renderAdvanceChatStatuses();
    if(typeof renderStudentInbox==='function') renderStudentInbox();
}
async function respondAdvanceOffer(id,accept) {
    const record=hbStudentAdvanceRecords.find(r=>r.id===id);
    if(!record)return;
    try {
      if(HomeboundStore.configured) await HomeboundStore.respondReservationOffer(id,record.token,accept);
      else {
        const item=hbDemoAdvance.find(r=>r.id===id);
        if(!item||item.status!=='Alternative Offered')throw Error('This offer is no longer available.');
        const changedAt=new Date().toISOString();
        if(accept){item.moveIn=item.offeredStart;item.moveOut=item.offeredEnd;item.acceptedOfferStart=item.offeredStart;item.acceptedOfferEnd=item.offeredEnd;item.acceptedOfferAt=changedAt;item.offeredStart=null;item.offeredEnd=null;item.offerMessage='';item.status='Pending';}
        else item.status='Declined';
        item.statusChangedAt=changedAt;
        const c=demoConversations.find(c=>c.id===item.conversationId);
        c?.messages.push({id:crypto.randomUUID(),sender:'student',body:accept?'I accept the offered dates. Please review my updated request.':'I decline the offered dates.',created_at:new Date().toISOString()});
        if(c){c.updatedAt=new Date().toISOString();saveDemoConversations();}
        hbSaveDemoAdvance();
      }
      if(accept && !HomeboundStore.configured) { const local=hbStudentAdvanceRecords.find(r=>r.id===id); if(local) local.acceptedOfferAt=new Date().toISOString(); }
      await refreshStudentAdvanceStatuses();await refreshStudentChat();
      showToast(accept?'New dates sent for owner review.':'Offer declined.','success');
    }catch(e){showToast(`Could not respond: ${e.message}`,'error');}
}
// The history filter affects only the lower section; it never hides pending approvals.
let hbReservationHistoryFilter = 'all';
function hbSetReservationHistoryFilter(value) {
    const valid = ['all', 'approved', 'declined', 'cancelled'];
    hbReservationHistoryFilter = valid.includes(value) ? value : 'all';
    const select = document.getElementById('hbReservationHistoryFilter');
    if (select) select.value = hbReservationHistoryFilter;
    hbRenderOwnerReservations();
}
function hbReservationTime(record) {
    const timestamp = record.created_at || record.createdAt || record.updated_at || record.updatedAt || '';
    const time = Date.parse(timestamp);
    return Number.isFinite(time) ? time : 0;
}
function hbReservationHistoryMatches(record) {
    if (hbReservationHistoryFilter === 'all') return true;
    const status = String(record.status || 'Pending').toLowerCase();
    // Include descriptive cancellation variants without renaming saved status values.
    return hbReservationHistoryFilter === 'cancelled'
        ? status.startsWith('cancel')
        : status === hbReservationHistoryFilter;
}
// Format only displayed reservation dates: retain ISO for backend validation.
function hbReservationDisplayDate(raw) {
    const text = String(raw ?? '');
    const match = /^(\d{4})-(\d{2})-(\d{2})(?=$|T|\s)/.exec(text);
    return match ? `${match[2]}/${match[3]}/${match[1]}` : text;
}
function hbReservationRow(r) {
    const status = String(r.status || 'Pending');
    const name = r.student_name || r.studentName || 'Student';
    const email = r.student_email || r.studentEmail || '';
    const phone = r.student_phone || r.studentPhone || '';
    const listing = r.listing_id || r.listingId;
    const room = r.room_name || r.roomName || 'Room not specified';
    const slot = r.bed_slot || r.bedSlot || '';
    const start = hbReservationDisplayDate(r.move_in_date || r.moveIn);
    const end = hbReservationDisplayDate(r.move_out_date || r.moveOut);
    const monthlyRent = r.monthly_rent || r.monthlyRent;
    const dueDay = r.due_day || r.dueDay;
    const id = escHtml(String(r.id));
    const acceptedOfferAt = r.student_accepted_offer_at || r.acceptedOfferAt || null;
    const acceptedOffer = Boolean(acceptedOfferAt);
    let actions = '';
    if (status === 'Pending' || status === 'Pending Approval') {
        actions = `
          <button type="button" class="hb-resv-action is-approve" title="Approve and set rent terms" aria-label="Approve and set rent terms" onclick="openReservationReview('${id}','Approved')"><i class="fa-solid fa-check" aria-hidden="true"></i></button>
          ${!acceptedOffer ? `<button type="button" class="hb-resv-action is-offer" title="Offer alternative dates" aria-label="Offer alternative dates" onclick="openReservationReview('${id}','Alternative Offered')"><i class="fa-solid fa-calendar-plus" aria-hidden="true"></i></button>` : ''}
          <button type="button" class="hb-resv-action is-decline" title="Decline reservation" aria-label="Decline reservation" onclick="reviewAdvanceReservation('${id}','Declined')"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>`;
    } else if (status === 'Alternative Offered') {
        // The owner may withdraw an offer while the student is still deciding.
        // Keep the waiting badge and offered-date details unchanged.
        actions = `<button type="button" class="hb-resv-action is-decline" title="Cancel reservation and alternative-date offer" aria-label="Cancel reservation and alternative-date offer" onclick="reviewAdvanceReservation('${id}','Cancelled')"><i class="fa-solid fa-ban" aria-hidden="true"></i></button>`;
    } else if (status === 'Declined') {
        actions = `<button type="button" class="hb-resv-action is-offer" title="Offer new dates" aria-label="Offer new dates" onclick="openReservationReview('${id}','Alternative Offered')"><i class="fa-solid fa-calendar-plus" aria-hidden="true"></i></button>`;
    } else if (status === 'Approved') {
        // Reservation History: the only owner action on an approved reservation is Cancel.
        // Rent terms already belong to the reservation and are still available in
        // the separate tenant-assignment workflow; no assignment shortcut here.
        actions = `<button type="button" class="hb-resv-action is-decline" title="Cancel reservation" aria-label="Cancel reservation" onclick="reviewAdvanceReservation('${id}','Cancelled')"><i class="fa-solid fa-ban" aria-hidden="true"></i></button>`;
    }

    return `<article class="hb-resv-card" data-reservation-status="${escHtml(status)}">
      <div class="hb-resv-card-top">
        <span class="hb-resv-person-icon" aria-hidden="true"><i class="fa-solid fa-user"></i></span>
        <div class="hb-resv-person"><strong>${escHtml(name)}</strong><small>${email ? escHtml(email) : 'Student reservation'}</small></div>
        <span class="hb-resv-status">${escHtml(status)}</span>
      </div>
      <div class="hb-resv-card-info">
        <div class="hb-resv-info-row"><i class="fa-solid fa-building" aria-hidden="true"></i><span><strong>${escHtml(lookupPropertyName(listing))}</strong> · ${escHtml(room)}${slot ? ` / ${escHtml(slot)}` : ''}</span></div>
        <div class="hb-resv-info-row"><i class="fa-regular fa-calendar-days" aria-hidden="true"></i><span>${escHtml(start || '—')} to ${escHtml(end || '—')} <span class="text-slate-400">(checkout)</span></span></div>
        ${phone ? `<div class="hb-resv-info-row"><i class="fa-solid fa-phone" aria-hidden="true"></i><span>${escHtml(phone)}</span></div>` : ''}
        ${r.activated_tenancy_id ? `<div class="hb-resv-extra"><i class="fa-solid fa-circle-check" aria-hidden="true"></i> Rental active</div>` : ''}
        ${acceptedOffer && ['Pending','Pending Approval'].includes(status) ? `<div class="hb-resv-extra border border-emerald-200 bg-emerald-50 rounded-lg p-2.5 text-emerald-900" role="status"><i class="fa-solid fa-circle-check mr-1" aria-hidden="true"></i><strong>Student accepted alternative dates</strong><span class="block text-xs mt-1">${escHtml(hbReservationDisplayDate(r.student_accepted_offer_start || r.acceptedOfferStart || r.move_in_date || r.moveIn))} to ${escHtml(hbReservationDisplayDate(r.student_accepted_offer_end || r.acceptedOfferEnd || r.move_out_date || r.moveOut))} · Awaiting your final approval</span></div>` : ''}
        ${status === 'Alternative Offered' ? `<div class="hb-resv-extra"><span role="status" class="inline-flex items-center rounded-full border border-slate-300 bg-white px-2.5 py-1 mb-2 text-[10px] font-bold text-slate-700"><i class="fa-regular fa-clock mr-1.5" aria-hidden="true"></i>Waiting for student's approval</span><div><strong>Alternative dates:</strong> ${escHtml(hbReservationDisplayDate(r.offered_start || r.offeredStart))} to ${escHtml(hbReservationDisplayDate(r.offered_end || r.offeredEnd))} · Awaiting student</div></div>` : ''}
        ${status === 'Approved' && monthlyRent ? `<div class="hb-resv-extra"><strong>Scheduled rental:</strong> ${formatPeso(monthlyRent)} / month${dueDay ? ` · Due day ${escHtml(String(dueDay))}` : ''}</div>` : ''}
      </div>
      ${status === 'Cancelled' || status.startsWith('Cancelled ') ? '' : `<div class="hb-resv-card-bottom">
        <span class="hb-resv-action-label">${acceptedOffer && ['Pending','Pending Approval'].includes(status) ? 'Final decision required' : ['Pending', 'Pending Approval'].includes(status) ? 'Review request' : actions ? 'Manage request' : 'Record available'}</span>
        <div class="hb-resv-actions">${actions || '<i class="fa-solid fa-check-circle text-slate-300" aria-hidden="true"></i>'}</div>
      </div>`}
    </article>`;
}
function hbRenderOwnerReservations() {
    const pendingTarget = document.getElementById('advanceOwnerPendingList');
    const historyTarget = document.getElementById('advanceOwnerList');
    if (!pendingTarget || !historyTarget) return;
    const records = Array.isArray(hbAdvanceOwnerRecords) ? hbAdvanceOwnerRecords : [];
    const pending = records.filter(r => ['Pending', 'Pending Approval', 'Alternative Offered'].includes(r.status || 'Pending'))
        .sort((a,b) => new Date(b.student_accepted_offer_at || b.acceptedOfferAt || b.created_at || b.createdAt || 0).getTime() - new Date(a.student_accepted_offer_at || a.acceptedOfferAt || a.created_at || a.createdAt || 0).getTime());
    const history = records.filter(r => !['Pending', 'Pending Approval', 'Alternative Offered'].includes(r.status || 'Pending'));
    const filtered = history.filter(hbReservationHistoryMatches).sort((a, b) => {
        // Approved requests remain first, regardless of the other records' dates.
        const aApproved = a.status === 'Approved' ? 1 : 0;
        const bApproved = b.status === 'Approved' ? 1 : 0;
        return bApproved - aApproved || hbReservationTime(b) - hbReservationTime(a);
    });
    const pendingCount = document.getElementById('hbReservationsPendingTotal');
    if (pendingCount) pendingCount.textContent = String(pending.length);
    const historyCount = document.getElementById('hbReservationsHistoryTotal');
    if (historyCount) historyCount.textContent = String(filtered.length);
    if (typeof hbSetOwnerSidebarCount === 'function') {
        hbSetOwnerSidebarCount('badgeReservationCount', pending.length);
    } else {
        const badge = document.getElementById('badgeReservationCount');
        if (badge) {
            badge.textContent = String(pending.length);
            badge.style.display = pending.length > 0 ? '' : 'none';
        }
    }
    const select = document.getElementById('hbReservationHistoryFilter');
    if (select) select.value = hbReservationHistoryFilter;
    pendingTarget.innerHTML = pending.length ? pending.map(hbReservationRow).join('')
        : '<p class="hb-resv-empty"><i class="fa-regular fa-circle-check" aria-hidden="true"></i> No reservations awaiting approval.</p>';
    historyTarget.innerHTML = filtered.length ? filtered.map(hbReservationRow).join('')
        : `<p class="hb-resv-empty"><i class="fa-regular fa-folder-open" aria-hidden="true"></i>${history.length ? 'No reservations match this filter.' : 'No reviewed reservations yet.'}</p>`;
}
async function loadAdvanceReservations() {
    const list = document.getElementById('advanceOwnerList');
    if (!list) return;
    try {
        hbAdvanceOwnerRecords = HomeboundStore.configured
            ? (activeOwner ? await HomeboundStore.listAdvanceReservations() : [])
            : hbDemoAdvance;
        hbRenderOwnerReservations();
    } catch (e) {
        const msg = `Could not load requests: ${e.message}`;
        const pending = document.getElementById('advanceOwnerPendingList');
        if (pending) pending.textContent = msg;
        list.textContent = msg;
    }
}
function openReservationReview(id,action) {
    const record=hbAdvanceOwnerRecords.find(r=>r.id===id);if(!record)return;
    document.getElementById('reservationReviewId').value=id;
    document.getElementById('reservationReviewAction').value=action;
    const isApproval=action==='Approved'||action==='Finalize Rent';
    if (action === 'Alternative Offered' && (record.student_accepted_offer_at || record.acceptedOfferAt)) {
        showToast('Student already accepted the offered dates. Approve or decline this request.', 'error'); return;
    }
    document.getElementById('reservationReviewTitle').textContent=action==='Finalize Rent'?'Complete rent details':isApproval?'Approve and record rent terms':'Offer alternative dates';
    document.getElementById('reservationReviewSummary').textContent=`${record.student_name||record.studentName} · ${record.room_name||record.roomName} · ${hbReservationDisplayDate(record.move_in_date||record.moveIn)} to ${hbReservationDisplayDate(record.move_out_date||record.moveOut)}`;
    document.getElementById('reservationApprovalFields').classList.toggle('hidden',!isApproval);
    document.getElementById('reservationOfferFields').classList.toggle('hidden',isApproval);
    const property = (typeof getOwnerListings === 'function' ? getOwnerListings() : []).find(p => String(p.id)===String(record.listing_id || record.listingId));
    const room = property?.rooms?.find(x=>x.name===(record.room_name || record.roomName));
    document.getElementById('reservationMonthlyRent').value=record.monthly_rent ?? record.monthlyRent ?? (Number(room?.price)>0 ? room.price : '');
    document.getElementById('reservationDueDay').value=Number((record.move_in_date||record.moveIn||'').slice(-2))||1;
    const today=localDateISO(new Date());
    document.getElementById('reservationOfferStart').min=today;
    document.getElementById('reservationOfferEnd').min=today;
    document.getElementById('reservationOfferStart').value='';document.getElementById('reservationOfferEnd').value='';
    document.getElementById('reservationOfferNote').value='';
    document.getElementById('reservationReviewSubmit').textContent=action==='Finalize Rent'?'Save rent terms':isApproval?'Approve and schedule':'Send date offer';
    document.getElementById('modalReservationReview').classList.remove('hidden');
}
async function submitReservationReview(event) {
  event.preventDefault();const action=document.getElementById('reservationReviewAction').value;
  const id=document.getElementById('reservationReviewId').value;
  const payload={id,action,monthlyRent:['Approved','Finalize Rent'].includes(action)?Number(document.getElementById('reservationMonthlyRent').value):null,
    dueDay:['Approved','Finalize Rent'].includes(action)?Number(document.getElementById('reservationDueDay').value):null,
    offerStart:document.getElementById('reservationOfferStart').value,
    offerEnd:document.getElementById('reservationOfferEnd').value,note:document.getElementById('reservationOfferNote').value.trim()};
  if(['Approved','Finalize Rent'].includes(action)&&(!payload.monthlyRent||!Number.isInteger(payload.dueDay)||payload.dueDay<1||payload.dueDay>31)){
    showToast('Enter monthly rent and a due day from 1–31.','error');return;
  }
  if(action==='Alternative Offered'&&(!payload.offerStart||!payload.offerEnd||payload.offerEnd<=payload.offerStart)){
    showToast('Choose a new move-in and later checkout date.','error');return;
  }
  const button=document.getElementById('reservationReviewSubmit');button.disabled=true;
  try {
    const applied = await reviewAdvanceReservation(id,action,payload);
    if (applied) closeModal('modalReservationReview');
  }catch(_){/* Review function already displays the error. */}
  finally{button.disabled=false;}
}
async function reviewAdvanceReservation(id,status,payload={}) {
  if(!['Approved','Declined','Cancelled','Alternative Offered','Finalize Rent'].includes(status))return false;
  if (['Declined','Cancelled'].includes(status) && !await homeboundConfirm({title: status === 'Declined' ? 'Decline reservation?' : 'Cancel reservation?', message: `${status === 'Declined' ? 'Decline' : 'Cancel'} this request?`, confirmLabel: status === 'Declined' ? 'Decline request' : 'Cancel request'})) return false;
  try {
    if(HomeboundStore.configured){
      const changed=status==='Finalize Rent' ? await HomeboundStore.finalizeReservationRent(id,payload.monthlyRent,payload.dueDay)
        : await HomeboundStore.reviewReservation({id,action:status,...payload});
      if(!changed)throw Error('Reservation is no longer pending. Refresh.');
    }else{
      const item=hbDemoAdvance.find(r=>r.id===id);
      if(!item || !((item.status==='Pending'&&status!=='Cancelled')||(item.status==='Declined'&&status==='Alternative Offered')||(item.status==='Approved'&&['Cancelled','Finalize Rent'].includes(status))||(item.status==='Alternative Offered'&&status==='Cancelled')))throw Error('Cannot review this request.');
      if (item.status==='Pending' && item.acceptedOfferAt && status==='Alternative Offered') throw Error('Student accepted the proposed dates. Approve or decline this request.');
      if(status==='Finalize Rent'){item.monthlyRent=payload.monthlyRent;item.dueDay=payload.dueDay;}
      if(status==='Approved'){
        for(let d=item.moveIn;d<item.moveOut;d=hbCalNext(d)){
          const room=dormsData.find(x=>x.id===item.listingId)?.rooms.find(r=>r.name===item.roomName);
          const bed=displayBedSlots(room).find(b=>b.id===item.bedSlot);
          if(!bed||!['available','expected'].includes(hbCalBedStatus(bed,d,item.listingId,item.roomName).status))throw Error('Dates are no longer available.');
        }
        item.monthlyRent=payload.monthlyRent;item.dueDay=payload.dueDay;
      }
      if(status==='Alternative Offered'){
        item.offeredStart=payload.offerStart;item.offeredEnd=payload.offerEnd;item.offerMessage=payload.note;
      }
      if(status!=='Finalize Rent') {item.status=status;item.statusChangedAt=new Date().toISOString();}
      const c=demoConversations.find(c=>c.id===item.conversationId);
      if(c){c.messages.push({id:crypto.randomUUID(),sender:'owner',body:status==='Approved'?'Reservation approved. Rent terms recorded for your scheduled move-in.':status==='Alternative Offered'?`Alternative dates offered: ${payload.offerStart} to ${payload.offerEnd}. ${payload.note||''}`:`Reservation ${status.toLowerCase()}.`,created_at:new Date().toISOString()});c.updatedAt=new Date().toISOString();saveDemoConversations();}
      hbSaveDemoAdvance();
      const room=dormsData.find(x=>x.id===item.listingId)?.rooms.find(r=>r.name===item.roomName);
      const bed=room&&displayBedSlots(room).find(b=>b.id===item.bedSlot);
      if(bed){if(status==='Approved')bed.reservedFor=item.moveIn;else if(status!=='Finalize Rent')delete bed.reservedFor;}
    }
    await loadAdvanceReservations();refreshListingViews();refreshStudentAdvanceStatuses();
    if(typeof loadOwnerInbox==='function'&&currentPortal==='owner')await loadOwnerInbox();
    showToast(status==='Alternative Offered'?'Alternative dates sent in chat.':`Reservation ${status.toLowerCase()}.`,'success');
    return true;
  }catch(e){showToast(`Could not review: ${e.message}`,'error');throw e;}
}

// Optional announcement photo, saved with its notice in the existing text RPC.
// This marker is internal to Homebound and is never interpreted as HTML.
let hbAnnouncementPhotoUrl = null;
const HB_ANNOUNCEMENT_IMAGE_MARKER = /(?:\n\n)?\[HB_ANNOUNCEMENT_IMAGE:(https:\/\/[^\]\s]+)\]\s*$/;
function hbAnnouncementParts(raw) {
    const body=String(raw || '');
    const match=body.match(HB_ANNOUNCEMENT_IMAGE_MARKER);
    const text=match ? body.slice(0,match.index) : body;
    const src=match && typeof safeImageUrl === 'function' ? safeImageUrl(match[1]) : null;
    const image=src && src !== FALLBACK_IMAGE
        ? `<a href="${src}" target="_blank" rel="noopener noreferrer" aria-label="View announcement photo"><img src="${src}" alt="Announcement photo" loading="lazy" class="mt-3 max-h-64 w-auto max-w-full rounded-lg border border-slate-200 object-contain" onerror="onImageLoadError(this)"></a>` : '';
    return {text:escHtml(text), image};
}
function previewAnnouncementPhoto(input) {
    const file=input?.files?.[0];
    if(!file){clearAnnouncementPhoto();return;}
    if(!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size<1 || file.size>5*1024*1024){
        showToast('Choose a nonempty JPG, PNG or WebP image up to 5 MB.','error');
        clearAnnouncementPhoto();return;
    }
    if(hbAnnouncementPhotoUrl) URL.revokeObjectURL(hbAnnouncementPhotoUrl);
    hbAnnouncementPhotoUrl=URL.createObjectURL(file);
    document.getElementById('announcementPhotoThumb').src=hbAnnouncementPhotoUrl;
    document.getElementById('announcementPhotoName').textContent=file.name;
    document.getElementById('announcementPhotoPreview').classList.remove('hidden');
}
function clearAnnouncementPhoto() {
    const input=document.getElementById('announcementPhotoFile');
    if(input)input.value='';
    if(hbAnnouncementPhotoUrl)URL.revokeObjectURL(hbAnnouncementPhotoUrl);
    hbAnnouncementPhotoUrl=null;
    document.getElementById('announcementPhotoPreview')?.classList.add('hidden');
    const thumb=document.getElementById('announcementPhotoThumb');
    if(thumb)thumb.removeAttribute('src');
}
function hbAnnouncementMessageHtml(body, className='text-sm text-slate-700 mt-1') {
    const parts=hbAnnouncementParts(body);
    return `<p class="${className} whitespace-pre-wrap">${parts.text}</p>${parts.image}`;
}

// Tenant announcements are readable only by a private tenancy token.
async function loadTenantAnnouncements() {
    const list=document.getElementById('ownerAnnouncements'),audience=document.getElementById('announcementAudience');
    if (!list || !audience) return;
    const selected=audience.value;
    audience.innerHTML='<option value="all">All active tenants</option>'+getOwnerListings().map(d=>`<option value="${escHtml(d.id)}">${escHtml(d.title)}</option>`).join('');
    audience.value=[...audience.options].some(o=>o.value===selected)?selected:'all';
    syncAnnouncementVisibility();
    const tenantSelect=document.getElementById('announcementTenantSelect');
    if(tenantSelect){const prev=tenantSelect.value;tenantSelect.innerHTML='<option value="">Choose active tenant</option>'+tenantRecords.filter(t=>t.status==='Active').map(t=>`<option value="${escHtml(t.id)}">${escHtml(t.tenant_name)} · ${escHtml(lookupPropertyName(t.listing_id))}</option>`).join('');tenantSelect.value=prev;}
    try {
        const records=HomeboundStore.configured ? activeOwner ? await HomeboundStore.listAnnouncements():[] : hbDemoAnnouncements;
        list.innerHTML=records.length ? records.map(a=>`<div class="rounded-xl border border-slate-200 p-3"><strong>${escHtml(a.title)}</strong>
            ${hbAnnouncementMessageHtml(a.body)}<p class="text-xs text-slate-500 mt-2">${escHtml(a.created_at?new Date(a.created_at).toLocaleString():new Date().toLocaleString())} · ${a.listing_id?escHtml(lookupPropertyName(a.listing_id)):'All active tenants'}</p></div>`).join('') : '<p class="text-xs text-slate-500">No announcements yet.</p>';
    }catch(e){list.textContent=`Could not load announcements: ${e.message}`;}
}
async function submitTenantAnnouncement(event) {
    event.preventDefault();
    const title=document.getElementById('announcementTitle').value.trim(),body=document.getElementById('announcementBody').value.trim();
    const audience=document.getElementById('announcementAudience').value;
    const isPublic=audience==='all'&&Boolean(document.getElementById('announcementPublic')?.checked);
    if(!title || !body)return;
    const button=event.target.querySelector('[type=submit]');
    const file=document.getElementById('announcementPhotoFile')?.files?.[0] || null;
    if(file && (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size<1 || file.size>5*1024*1024)) {
        showToast('Choose a nonempty JPG, PNG or WebP image up to 5 MB.','error');return;
    }
    button.disabled=true;
    const originalButtonText=button.textContent;
    try {
        let announcementBody=body;
        if(file){
            if(HomeboundStore.configured){
                button.textContent='Uploading photo…';
                const photoUrl=await HomeboundStore.uploadImage(file);
                announcementBody+=`\n\n[HB_ANNOUNCEMENT_IMAGE:${photoUrl}]`;
            }else{
                // Demo mode can preview, but not preserve an image without online storage.
                showToast('Sign in with Supabase to publish a photo. Text-only notices work in demo mode.','error');return;
            }
        }
        if(announcementBody.length>1500){
            showToast('Message is too long with the photo link. Shorten the text and try again.','error');return;
        }
        button.textContent='Publishing…';
        if(HomeboundStore.configured) await HomeboundStore.publishAnnouncement(audience==='all'?null:audience,title,announcementBody,isPublic);
        else hbDemoAnnouncements.unshift({id:crypto.randomUUID(),listing_id:audience==='all'?null:audience,
            targets:tenantRecords.filter(t=>t.status==='Active' && (audience==='all'||t.listing_id===audience)).map(t=>t.announcement_token),
            is_public:isPublic,title,body:announcementBody,created_at:new Date().toISOString()});
        event.target.reset();clearAnnouncementPhoto();document.getElementById('announcementPublic').checked=true;
        syncAnnouncementVisibility();await loadTenantAnnouncements();await loadPublicAnnouncements();
        showToast(isPublic?'Announcement posted to the Community Updates board.':'Private tenant announcement published.','success');
    }catch(e){showToast(`Announcement failed: ${e.message}`,'error');}
    finally{button.disabled=false;button.textContent=originalButtonText;}
}
function syncAnnouncementVisibility() {
    const publicOption=document.getElementById('publicAnnouncementOption');
    const checkbox=document.getElementById('announcementPublic');
    const universal=document.getElementById('announcementAudience')?.value==='all';
    const wasHidden=Boolean(publicOption?.classList.contains('hidden'));
    if(publicOption)publicOption.classList.toggle('hidden',!universal);
    if(checkbox && !universal) checkbox.checked=false;
    else if(checkbox && universal && wasHidden) checkbox.checked=true;
}
function copySelectedTenantUpdatesLink() {
    const id=document.getElementById('announcementTenantSelect')?.value;
    if(!id) {showToast('Select an active tenant first.','error');return;}
    copyTenantUpdatesLink(id);
}
// Public announcements are visible to students; record read-state locally per device.
const HB_PUBLIC_ANNOUNCEMENT_SEEN = 'homebound-public-announcement-last-seen-v1';
let hbLatestPublicNoticeDate = '';
function hbMarkPublicAnnouncementsRead() {
    if (!hbLatestPublicNoticeDate) return;
    try { localStorage.setItem(HB_PUBLIC_ANNOUNCEMENT_SEEN, hbLatestPublicNoticeDate); }
    catch (_) { /* Local storage may be disabled. */ }
    document.getElementById('announcementUnreadBadge')?.classList.add('hidden');
}
function hbUpdateAnnouncementBadge(records) {
    const badge = document.getElementById('announcementUnreadBadge');
    if (!badge) return;
    hbLatestPublicNoticeDate = records.length ? String(records[0].created_at || '') : '';
    let seen = '';
    try { seen = localStorage.getItem(HB_PUBLIC_ANNOUNCEMENT_SEEN) || ''; }
    catch (_) { /* Treat as not seen. */ }
    const unread = records.filter(r => String(r.created_at || '') > seen).length;
    const panelIsOpen = !document.getElementById('studentAnnouncementSection')?.classList.contains('hidden');
    if (panelIsOpen && currentPortal === 'student') {
        hbMarkPublicAnnouncementsRead();
        return;
    }
    badge.textContent = String(Math.min(unread, 99));
    badge.classList.toggle('hidden', currentPortal !== 'student' || unread === 0);
}
// Show the original announcement creation time in Philippine local time.
// Do not substitute the current time when a stored timestamp is absent.
function hbCommunityTimestamp(value) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return new Intl.DateTimeFormat('en-PH', {
        timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit', hour12: true
    }).format(date);
}

async function loadPublicAnnouncements() {
    const feed=document.getElementById('publicAnnouncementFeed');
    if(!feed) return;
    const headline=document.getElementById('publicAnnouncementHeadline');
    try {
        const response=HomeboundStore.configured
            ? await HomeboundStore.publicAnnouncements()
            : hbDemoAnnouncements.filter(a=>a.is_public);
        // Supabase RPC may return a JSON array or a serialized JSON value.
        const records=typeof response==='string' ? JSON.parse(response) : response;
        if(!Array.isArray(records)) throw new Error('Unexpected public announcements response');
        records.sort((a,b)=>String(b.created_at||'').localeCompare(String(a.created_at||'')));
        hbUpdateAnnouncementBadge(records);
        if(headline) headline.textContent=records.length
            ? `${records.length} public update${records.length===1?'':'s'}`
            : 'No public announcements yet';
        feed.innerHTML=records.length ? records.slice(0,10).map(a=>
            `<article class="hb-notice"><div class="flex flex-wrap items-start justify-between gap-2"><strong class="text-slate-900">${escHtml(a.title)}</strong><time class="text-[11px] text-slate-500 whitespace-nowrap"${a.created_at && !Number.isNaN(new Date(a.created_at).getTime()) ? ` datetime="${escHtml(new Date(a.created_at).toISOString())}"` : ''}>${escHtml(hbCommunityTimestamp(a.created_at))}</time></div>${hbAnnouncementMessageHtml(a.body,'text-slate-700 mt-2')}</article>`
        ).join(''):'<p class="text-slate-500 text-xs">The landlord has not published a public notice yet.</p>';
    } catch(err) {
        console.warn('Community Updates could not load:',err);
        if(headline)headline.textContent='Unable to load updates';
        feed.innerHTML='<p class="text-xs text-amber-800">Updates could not be loaded. Check your connection or whether the latest Supabase SQL migration was applied.</p>';
    }
}
function copyTenantUpdatesLink(tenancyId) {
    const tenant=tenantRecords.find(t=>t.id===tenancyId);
    if(!tenant?.announcement_token) {showToast('Tenant access link not available. Refresh tenant records after applying the SQL migration.','error');return;}
    const url=new URL(location.href);
    url.searchParams.set('tenant-updates',tenant.announcement_token);
    url.hash='';
    if(navigator.clipboard?.writeText) navigator.clipboard.writeText(url.toString())
        .then(()=>showToast('Private tenant update link copied. Share it only with this tenant.','success'))
        .catch(()=>prompt('Copy private tenant updates link',url.toString()));
    else prompt('Copy private tenant updates link',url.toString());
}
async function loadTenantUpdates() {
    const box=document.getElementById('tenantUpdatesList');if(!box)return;
    const token=new URLSearchParams(location.search).get('tenant-updates');
    try {
        if(!token || !/^[a-f\d-]{36}$/i.test(token))throw new Error('Invalid tenant link');
        const records=HomeboundStore.configured?await HomeboundStore.tenantAnnouncements(token):
            hbDemoAnnouncements.filter(a=>(a.targets||[]).includes(token));
        box.innerHTML=records.length?records.map(a=>`<article class="border rounded-xl p-4"><h3 class="font-bold">${escHtml(a.title)}</h3>
          ${hbAnnouncementMessageHtml(a.body,'text-sm text-slate-700 mt-2')}<p class="text-xs text-slate-500 mt-2">${escHtml(new Date(a.created_at).toLocaleString())}</p></article>`).join('')
            : '<p class="text-sm text-slate-500">No announcements for this tenancy yet.</p>';
    }catch(e){box.textContent=`Cannot show updates: ${e.message}`;}
}
function closeTenantUpdates() {
    document.getElementById('tenantUpdatesView')?.classList.add('hidden');
    const url=new URL(location.href);url.searchParams.delete('tenant-updates');history.replaceState(null,'',url.pathname+url.search+url.hash);
}
async function editPlannedEndDate(tenancyId) {
    const t=tenantRecords.find(t=>t.id===tenancyId && t.status==='Active');if(!t)return;
    const value=prompt('Expected move-out date (YYYY-MM-DD). Leave blank to clear the estimate.',t.planned_end_date||'');
    if(value===null)return;
    if(value && (!/^\d{4}-\d{2}-\d{2}$/.test(value)||value<currentPhilippineDate())) {showToast('Enter a valid future date.','error');return;}
    try {
        if(HomeboundStore.configured) {await HomeboundStore.setPlannedEndDate(t.id,value||null);await Promise.all([loadListings(),loadOwnerRentData()]);}
        else {
            t.planned_end_date=value||null;
            const room=dormsData.find(d=>d.id===t.listing_id)?.rooms.find(r=>r.name===t.room_name);
            const bed=room?.beds.find(b=>b.id===t.bed_slot);
            if(bed){if(value)bed.availableFrom=value;else delete bed.availableFrom;}
            renderAdminTables();refreshListingViews();
        }
        showToast('Expected move-out date updated. This is not an automatic tenancy end.','success');
    }catch(e){showToast(`Could not save date: ${e.message}`,'error');}
}

function setAnalyticsView() {
    // Analytics is now one owner-only workspace; retain this function for compatibility.
    document.querySelectorAll('#tabContentAnalytics [data-analytics-view]')
        .forEach(block => block.classList.remove('hidden'));
    requestAnimationFrame(() => {
        reportCharts.forEach(chart => { try { chart.resize(); } catch (_) {} });
        try { hbForecastChart?.resize(); } catch (_) {}
    });
}

function renderHomeboundForecast() {
    const rows=document.getElementById('forecastMonthlyRows');
    if(!rows)return;
    const period=homeboundAnalyticsMonths();
    hbForecastChart?.destroy();hbForecastChart=null;
    if(!period.valid){
        rows.innerHTML='<tr><td colspan="3">Select a valid month range.</td></tr>';
        hbAnalyticsSet('hbAnalyticsRecordedDues','—');
        hbAnalyticsSet('hbAnalyticsProjectedRent','—');
        hbAnalyticsEmpty('hbAnalyticsForecastEmpty',true);
        return;
    }
    const today=currentPhilippineDate();
    const currentMonth=today.slice(0,7);
    const [year,month]=currentMonth.split('-').map(Number);
    const nextDate=new Date(year,month,1);
    const nextKey=`${nextDate.getFullYear()}-${String(nextDate.getMonth()+1).padStart(2,'0')}`;
    const nextLabel=nextDate.toLocaleString('en-PH',{month:'short',year:'numeric'});
    const nextLast=`${nextKey}-${String(new Date(nextDate.getFullYear(),nextDate.getMonth()+1,0).getDate()).padStart(2,'0')}`;
    const nextFirst=`${nextKey}-01`;
    // Match the Paid/Unpaid property chart: All Data includes rent history for
    // Current Tenants only; archive and ended tenancies are never mixed in.
    const currentTenantIds=homeboundAnalyticsCurrentTenantIds();
    const payments=getPaymentViewRecords().filter(p=>period.mode!=='all'||
        currentTenantIds.has(String(p.tenantId)));
    // Recorded dues: actual installment records for the selected month(s),
    // regardless of whether the landlord has marked them paid.
    const monthly=period.months.map(m=>{
        const relevant=payments.filter(p=>String(p.dueDate||'').slice(0,7)===m.key);
        const amount=relevant.reduce((n,p)=>n+Math.max(0,Number(p.amount)||0),0);
        return {key:m.key,label:m.label,amount,basis:'Recorded due'};
    });
    const recorded=monthly.reduce((sum,r)=>sum+r.amount,0);
    // Future estimate only for tenancies still expected to be active next month.
    const eligible=tenantRecords.filter(t=>t.status==='Active' &&
        (period.mode!=='all'||currentTenantIds.has(String(t.id))) &&
        t.start_date && t.start_date<=nextLast &&
        (!t.planned_end_date||t.planned_end_date>=nextFirst));
    const projected=eligible.reduce((n,t)=>n+Math.max(0,Number(t.monthly_rent)||0),0);
    const nextRecorded=payments.filter(p=>String(p.dueDate||'').slice(0,7)===nextKey);
    const nextRecordedTotal=nextRecorded.reduce((n,p)=>n+Math.max(0,Number(p.amount)||0),0);
    const nextScheduled=nextRecorded.length>0;
    const nextAmount=nextScheduled?nextRecordedTotal:projected;
    const nextBasis=nextScheduled?'Scheduled due':'Estimate';
    hbAnalyticsSet('hbAnalyticsRecordedDues',formatPeso(recorded));
    hbAnalyticsSet('hbAnalyticsProjectedRent',nextScheduled||eligible.length?formatPeso(nextAmount):'No active agreements');
    hbAnalyticsSet('hbAnalyticsEstimateLabel',`${nextScheduled?'Next month scheduled':'Next month estimate'} · ${nextLabel}`);
    const note=document.getElementById('forecastNote');
    if(note)note.textContent=nextScheduled
        ? `${nextLabel}: ${nextRecorded.length} recorded upcoming installment${nextRecorded.length===1?'':'s'}. Scheduled rent is not guaranteed income.`
        : `${nextLabel}: estimate from ${eligible.length} active agreement${eligible.length===1?'':'s'} expected to continue, excluding known move-outs. Not guaranteed income.`;
    const hasNextInPeriod=monthly.some(m=>m.key===nextKey);
    const displayRows=hasNextInPeriod?monthly.map(r=>r.key===nextKey?{...r,amount:nextAmount,basis:nextBasis}:r)
        : [...monthly,{key:nextKey,label:nextLabel,amount:nextAmount,basis:nextBasis}];
    rows.innerHTML=displayRows.length?displayRows.map(r=>`<tr><td>${escHtml(r.label)}</td><td>${escHtml(formatPeso(r.amount))}</td><td>${escHtml(r.basis)}</td></tr>`).join(''):
        '<tr><td colspan="3">No reporting months selected.</td></tr>';
    hbAnalyticsEmpty('hbAnalyticsForecastEmpty',recorded===0 && nextAmount===0);
    if(!window.Chart)return;
    const canvas=document.getElementById('chartRentMonthly');if(!canvas)return;
    hbForecastChart=new Chart(canvas,{
        type:'bar',
        data:{labels:displayRows.map(r=>r.label),datasets:[{
            label:'Monthly rent due / forecast',data:displayRows.map(r=>r.amount),
            backgroundColor:displayRows.map(r=>r.basis==='Recorded due'?'#64748b':'#16a34a'),
            borderRadius:5,maxBarThickness:45
        }]},
        options:{responsive:true,maintainAspectRatio:false,animation:false,
            plugins:{legend:{display:false},tooltip:{callbacks:{label:ctx=>
                `${displayRows[ctx.dataIndex]?.basis||'Amount'}: ${formatPeso(ctx.parsed.y)}`}}},
            scales:{y:{beginAtZero:true,ticks:{callback:hbAnalyticsMoneyAxis}},
                x:{ticks:{autoSkip:true,maxTicksLimit:7,maxRotation:0,font:{size:10}}}}}
    });
}