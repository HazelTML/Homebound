/* HOMEBOUND: date-accurate occupancy calendar. No personal tenancy data is exposed. */
const HB_CALENDAR_MONTH_LIMIT = 12;
const hbCalendarState = {
  context: 'student', listingId: null, roomName: null, bedSlot: null,
  month: new Date().toISOString().slice(0,7),
  start: null, end: null, days: [], busy: false, requestId: 0,
  ownerStart: null, ownerEnd: null, ownerBlocks: [], ownerSaving: false
};
function hbCalDate(year, month, day) {
  return `${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
}
function hbCalNext(date) {
  const t = new Date(`${date}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate()+1);
  return t.toISOString().slice(0,10);
}
function hbCalInRange(date,start,end) { return date>=start && date<end; }
/* Date blocks are independent of bed's Available / Occupied / Unavailable toggle.
   Demo records are local to the browser; Supabase blocks use owner-only RPCs. */
const HB_CAL_BLOCKS_KEY = 'homebound-owner-date-blocks-v1';
function hbCalDemoBlocks() {
  try {const rows=JSON.parse(localStorage.getItem(HB_CAL_BLOCKS_KEY) || '[]');
    return Array.isArray(rows) ? rows : [];
  } catch (_) {return [];}
}
function hbCalWriteDemoBlocks(rows) {
  localStorage.setItem(HB_CAL_BLOCKS_KEY, JSON.stringify(rows));
}
function hbCalPrev(date) {
  const d=new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate()-1);
  return d.toISOString().slice(0,10);
}
function hbCalBlockMatches(block, listingId, roomName, bedSlot, date) {
  return String(block.listing_id)===String(listingId) &&
    block.room_name===roomName && block.bed_slot===bedSlot &&
    date>=block.start_date && date<block.end_date;
}
function hbCalOwnerBlocksForBed() {
  const s=hbCalendarState;
  return hbCalDemoBlocks().filter(b =>
    String(b.listing_id)===String(s.listingId) &&
    b.room_name===s.roomName && b.bed_slot===s.bedSlot);
}

function hbCalBedStatus(bed, date, listingId, roomName) {
  const rows = Array.isArray(window.tenantRecords) ? window.tenantRecords : tenantRecords;
  const tenancies = rows.filter(t => t.listing_id === listingId && t.room_name === roomName && t.bed_slot === bed.id);
  const current = tenancies.find(t => t.start_date <= date &&
    date < hbCalNext(t.status === 'Ended' && t.end_date ? t.end_date : (t.planned_end_date || '2099-12-31')));
  if (current) return {status:'occupied', label:'Occupied'};
  const reserves = typeof hbDemoAdvance !== 'undefined' ? hbDemoAdvance : [];
  if (reserves.some(r => r.listingId===listingId && r.roomName===roomName && r.bedSlot===bed.id &&
      r.status==='Approved' && hbCalInRange(date,r.moveIn,r.moveOut||hbCalNext(r.moveIn))))
    return {status:'reserved', label:'Reserved'};
  if (bed.status==='Unavailable') return {status:'blocked',label:'Unavailable'};
  if (bed.status==='Occupied' && !tenancies.some(t=>t.status==='Active')) return {status:'blocked',label:'Unavailable: check tenancy record'};
  if (bed.status==='Occupied' && tenancies.some(t=>t.status==='Active' && date<t.start_date)) return {status:'available',label:'Available'};
  if (bed.status==='Occupied' && bed.availableFrom && date>bed.availableFrom) return {status:'expected',label:'Expected availability — owner must confirm move-out'};
  if (bed.status==='Occupied') return {status:'occupied',label:'Occupied'};
  return {status:'available',label:'Available'};
}
async function hbCalLoad() {
  const s=hbCalendarState, request=++s.requestId;
  s.busy=true; s.days=[]; if(s.context==='owner')s.ownerBlocks=[]; hbCalDraw();
  try {
    if(HomeboundStore.configured) {
      const result=await HomeboundStore.calendarDates(s.listingId,s.roomName,s.bedSlot,s.month);
      if(request!==s.requestId) return;
      s.days=Array.isArray(result)?result:[];
      if(s.context==='owner') {
        const {data,error}=await HomeboundStore.getClient()
          .from('homebound_bed_date_blocks')
          .select('id,start_date,end_date,reason')
          .eq('listing_id',s.listingId).eq('room_name',s.roomName)
          .eq('bed_slot',s.bedSlot)
          .gt('end_date',localDateISO(new Date()))
          .order('start_date',{ascending:true}).limit(100);
        if(error)throw error;
        if(request!==s.requestId)return;
        s.ownerBlocks=Array.isArray(data)?data:[];
      }
    } else {
      const listing=dormsData.find(d=>d.id===s.listingId);
      const room=listing?.rooms.find(r=>r.name===s.roomName);
      const bed=displayBedSlots(room).find(b=>b.id===s.bedSlot);
      if(!bed) throw Error('Bed no longer exists.');
      const [y,m]=s.month.split('-').map(Number), count=new Date(y,m,0).getDate();
      if(s.context==='owner')s.ownerBlocks=hbCalOwnerBlocksForBed()
        .filter(b=>b.end_date>localDateISO(new Date()))
        .sort((a,b)=>a.start_date.localeCompare(b.start_date));
      s.days=Array.from({length:count},(_,i)=>{
        const date=hbCalDate(y,m,i+1);
        const base=hbCalBedStatus(bed,date,s.listingId,s.roomName);
        const ownerBlock=hbCalDemoBlocks().some(block=>
          hbCalBlockMatches(block,s.listingId,s.roomName,s.bedSlot,date));
        return {date,...(ownerBlock && ['available','expected'].includes(base.status) ?
          {status:'owner-blocked',label:'Blocked by landlord'} : base)};
      });
    }
  } catch(error) {
    if(request!==s.requestId)return;
    s.days=[];
    const note=document.getElementById('hbCalendarNote');
    if(note)note.textContent=`Could not verify availability: ${error.message}`;
  } finally {
    if(request===s.requestId){s.busy=false;hbCalDraw();
      if(s.context==='owner')hbCalRenderOwnerBlocks();}
  }
}
function hbCalOpenOwner(listingId,roomName) {
  const listing=dormsData.find(d=>d.id===listingId), room=listing?.rooms.find(r=>r.name===roomName);
  if(!room)return;
  const select=document.getElementById('hbCalendarOwnerBed');
  select.replaceChildren(...displayBedSlots(room).map(b=>new Option(b.id.replace('bed-','Bed '),b.id)));
  hbCalendarState.context='owner';hbCalendarState.listingId=listingId;
  hbCalendarState.roomName=roomName;hbCalendarState.bedSlot=select.value;
  hbCalendarState.month=localDateISO(new Date()).slice(0,7);
  hbCalendarState.start=null;hbCalendarState.end=null;
  hbCalendarState.ownerStart=null;hbCalendarState.ownerEnd=null;
  hbCalendarState.ownerBlocks=[];
  document.getElementById('hbCalendarOwnerTitle').textContent=`${listing.title} · ${roomName}`;
  hbCalEnsureOwnerControls();
  document.getElementById('hbCalendarOwnerModal').classList.remove('hidden');
  hbCalRenderOwnerRange();
  void hbCalLoad();
}
function hbCalOpenStudent(listingId,roomName,bedSlot) {
  hbCalendarState.context='student';hbCalendarState.listingId=listingId;
  hbCalendarState.roomName=roomName;hbCalendarState.bedSlot=bedSlot;
  hbCalendarState.month=localDateISO(new Date()).slice(0,7);
  hbCalendarState.start=null;hbCalendarState.end=null;
  const studentLegend=document.querySelector('#modalAdvanceReservation .hb-calendar-legend');
  if(studentLegend && !studentLegend.querySelector('.hb-key-purple'))
    studentLegend.insertAdjacentHTML('beforeend',
      '<span><i class="hb-key hb-key-purple"></i> Owner-blocked</span>');
  hbCalUpdateDates();void hbCalLoad();
}
function hbCalSelectBed(bedSlot) {
  hbCalendarState.bedSlot=bedSlot;hbCalendarState.start=null;hbCalendarState.end=null;
  hbCalendarState.ownerStart=null;hbCalendarState.ownerEnd=null;
  hbCalUpdateDates();hbCalRenderOwnerRange();void hbCalLoad();
}
function hbCalChangeMonth(amount) {
  const [y,m]=hbCalendarState.month.split('-').map(Number);
  const d=new Date(Date.UTC(y,m-1+amount,1));
  const min=localDateISO(new Date()).slice(0,7);
  const max=new Date(Date.UTC(Number(min.slice(0,4)),Number(min.slice(5))-1+HB_CALENDAR_MONTH_LIMIT,1)).toISOString().slice(0,7);
  const next=d.toISOString().slice(0,7);
  if(next<min || next>max)return;
  hbCalendarState.month=next;void hbCalLoad();
}
function hbCalPick(date) {
  const s=hbCalendarState, d=s.days.find(x=>x.date===date);
  if(s.context!=='student'||s.busy||!d||!['available','expected'].includes(d.status)||date<=localDateISO(new Date()))return;
  if(!s.start || s.end || date<=s.start){
    // First click is the precise requested move-in date.
    s.start=date;s.end=null;
  } else {
    // Checkout is exclusive: the second clicked day IS the move-out date.
    // The bed becomes available for another tenancy on that date, after handover.
    s.end=date;
  }
  hbCalUpdateDates();hbCalDraw();
}
function hbCalUpdateDates() {
  const s=hbCalendarState;
  const a=document.getElementById('advanceMoveIn'),b=document.getElementById('advanceMoveOut');
  if(a)a.value=s.start||'';
  if(b)b.value=s.end||'';
  const label=document.getElementById('hbCalendarSelection');
  const moveIn=document.getElementById('hbCalendarMoveInLabel');
  const moveOut=document.getElementById('hbCalendarMoveOutLabel');
  if(moveIn)moveIn.textContent=s.start||'Not selected';
  if(moveOut)moveOut.textContent=s.end||'Not selected';
  if(label)label.textContent=s.start && !s.end ? 'Now select move-out date' : 'Select move-in and move-out date';
}
function hbCalDraw() {
  const s=hbCalendarState;
  const grid=document.getElementById(s.context==='owner'?'hbOwnerCalendarGrid':'hbStudentCalendarGrid');
  if(!grid)return;
  const heading=document.getElementById(s.context==='owner'?'hbOwnerCalendarMonth':'hbStudentCalendarMonth');
  const [y,m]=s.month.split('-').map(Number);
  if(heading)heading.textContent=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(y,m-1,1)));
  grid.replaceChildren();
  for(const day of ['Su','Mo','Tu','We','Th','Fr','Sa']){
    const h=document.createElement('span');h.className='hb-calendar-weekday';h.textContent=day;grid.append(h);
  }
  const offset=new Date(Date.UTC(y,m-1,1)).getUTCDay();
  for(let i=0;i<offset;i++) {const blank=document.createElement('span');blank.className='hb-calendar-empty';grid.append(blank);}
  if(s.busy){const loading=document.createElement('p');loading.className='hb-calendar-loading';loading.textContent='Checking dates…';grid.append(loading);return;}
  if(!s.days.length){const failed=document.createElement('p');failed.className='hb-calendar-loading';failed.textContent='Availability unavailable. Please retry.';grid.append(failed);return;}
  const today=localDateISO(new Date());
  for(const entry of s.days){
    const b=document.createElement('button');b.type='button';b.textContent=String(Number(entry.date.slice(-2)));
    const between=s.start && s.end && entry.date>s.start && entry.date<s.end;
    const isStart=s.context==='student' && entry.date===s.start;
    const isEnd=s.context==='student' && entry.date===s.end;
    b.className=`hb-calendar-day hb-day-${entry.status}${between?' hb-day-selected':''}${isStart?' hb-day-start':''}${isEnd?' hb-day-end':''}`;
    b.title=`${entry.date}: ${isStart?'Selected move-in':isEnd?'Selected move-out':entry.label||entry.status}`;
    b.setAttribute('aria-label',b.title);
    if(isStart||isEnd){b.setAttribute('aria-pressed','true');b.dataset.selectedDate=isStart?'move-in':'move-out';}
    const selectable=s.context==='student' && ['available','expected'].includes(entry.status)&&entry.date>today;
    const ownerSelectable=s.context==='owner' && entry.date>=today &&
      ['available','expected'].includes(entry.status);
    if(s.context==='owner' && s.ownerStart && s.ownerEnd &&
       entry.date>=s.ownerStart && entry.date<s.ownerEnd)
      b.classList.add('hb-owner-date-selection');
    if(s.context==='owner' && s.ownerStart === entry.date)
      b.classList.add('hb-owner-date-edge');
    b.disabled=!(selectable||ownerSelectable);
    if(selectable)b.addEventListener('click',()=>hbCalPick(entry.date));
    else if(ownerSelectable)b.addEventListener('click',()=>hbCalPickOwner(entry.date));
    grid.append(b);
  }
  const note=document.getElementById('hbCalendarNote');
  if(note && s.context==='student' && s.days.length)
    note.textContent='Dotted green = expected vacancy, subject to owner confirmation.';
}
async function hbCalValidateSelection() {
  const s=hbCalendarState;
  if(!s.start || !s.end || s.end<=s.start)throw Error('Choose both move-in and move-out dates on the calendar.');
  if(s.end>hbCalNext(new Date(Date.now()+365*86400000).toISOString().slice(0,10)))throw Error('Choose a stay within the next year.');
  if(HomeboundStore.configured){
    const result=await HomeboundStore.calendarCheck(s.listingId,s.roomName,s.bedSlot,s.start,s.end);
    if(!result?.available)throw Error(result?.reason||'Some dates are already occupied or reserved.');
  }else{
    for(let d=s.start;d<s.end;d=hbCalNext(d)){
      const listing=dormsData.find(l=>l.id===s.listingId),room=listing?.rooms.find(r=>r.name===s.roomName);
      const bed=displayBedSlots(room).find(b=>b.id===s.bedSlot);
      if(!['available','expected'].includes(hbCalBedStatus(bed,d,s.listingId,s.roomName).status) ||
         hbCalDemoBlocks().some(block=>hbCalBlockMatches(block,s.listingId,s.roomName,s.bedSlot,d)))
        throw Error('Selected dates include unavailable days.');
    }
  }
  return true;
}

/* Owner date management is distinct from clicking the bed availability toggles.
   The selected bed's dates are read-only for occupied / reserved intervals. */
function hbCalEnsureOwnerControls() {
  const modal=document.getElementById('hbCalendarOwnerModal');
  if(!modal)return;
  const close=modal.querySelector('button[aria-label="Close occupancy calendar"]');
  if(close && !modal.querySelector('[data-hb-cal-back]')){
    const group=document.createElement('div');
    group.className='flex items-center gap-2 shrink-0';
    close.before(group);
    const back=document.createElement('button');
    back.type='button';back.className=close.className;
    back.dataset.hbCalBack='true';
    back.setAttribute('aria-label','Back to room management');
    back.title='Back to room management';
    back.innerHTML='<i class="fa-solid fa-arrow-left" aria-hidden="true"></i>';
    back.addEventListener('click',()=>{
      if(typeof hbCalBackToRoomManagement==='function')hbCalBackToRoomManagement();
    });
    group.append(back,close);
  }
  const back=modal.querySelector('[data-hb-cal-back]');
  if(back){const canReturn=Boolean(typeof hbOwnerCalendarReturn!=='undefined' && hbOwnerCalendarReturn);
    back.hidden=!canReturn;back.style.display=canReturn?'':'none';}
  if(modal.querySelector('#hbOwnerDateManager'))return;
  const panel=document.createElement('section');
  panel.id='hbOwnerDateManager';
  panel.className='hb-owner-date-manager';
  panel.setAttribute('aria-label','Block or open dates for selected bed');
  panel.innerHTML=`
    <div class="hb-owner-date-manager-heading">
      <div><h4><i class="fa-regular fa-calendar-xmark" aria-hidden="true"></i> Date availability</h4>
        <p>Block a future date range for the bed selected above. This does not change its occupancy or bed status.</p>
      </div>
    </div>
    <p class="hb-owner-date-instructions">Select the first and last day on the calendar, or enter both dates below.</p>
    <div class="hb-owner-date-fields">
      <label>From <input id="hbOwnerBlockFrom" type="date" aria-label="First date to block"></label>
      <label>Through (inclusive) <input id="hbOwnerBlockThrough" type="date" aria-label="Last date to block"></label>
    </div>
    <div class="hb-owner-date-actions">
      <button type="button" id="hbOwnerBlockSave" class="hb-owner-date-block-action">
        <i class="fa-solid fa-calendar-xmark" aria-hidden="true"></i> Block selected dates
      </button>
      <button type="button" id="hbOwnerBlockClear" class="hb-owner-date-clear-action">Clear selection</button>
    </div>
    <p id="hbOwnerBlockFeedback" class="hb-owner-date-feedback" aria-live="polite"></p>
    <div class="hb-owner-date-existing">
      <h5>Dates you've blocked</h5>
      <div id="hbOwnerDateBlockList" aria-live="polite"></div>
    </div>`;
  const legend=modal.querySelector('.hb-calendar-legend');
  if(legend){
    legend.insertAdjacentHTML('beforeend','<span><i class="hb-key hb-key-purple"></i> Owner-blocked</span>');
    legend.after(panel);
  }else modal.querySelector('#hbOwnerCalendarGrid')?.after(panel);
  panel.querySelector('#hbOwnerBlockFrom').addEventListener('change',hbCalOwnerInputsChanged);
  panel.querySelector('#hbOwnerBlockThrough').addEventListener('change',hbCalOwnerInputsChanged);
  panel.querySelector('#hbOwnerBlockSave').addEventListener('click',()=>void hbCalOwnerSaveBlock());
  panel.querySelector('#hbOwnerBlockClear').addEventListener('click',()=>{
    hbCalendarState.ownerStart=null;hbCalendarState.ownerEnd=null;
    hbCalRenderOwnerRange();hbCalDraw();
  });
  panel.querySelector('#hbOwnerDateBlockList').addEventListener('click',event=>{
    const button=event.target.closest('[data-hb-open-block]');
    if(button && !button.disabled)void hbCalOwnerRemoveBlock(button.dataset.hbOpenBlock);
  });
}
function hbCalPickOwner(date) {
  const s=hbCalendarState;
  if(s.context!=='owner'||s.busy||s.ownerSaving)return;
  if(!s.ownerStart||s.ownerEnd||date<s.ownerStart){
    s.ownerStart=date;s.ownerEnd=null;
  }else{s.ownerEnd=hbCalNext(date);}
  hbCalRenderOwnerRange();hbCalDraw();
}
function hbCalOwnerInputsChanged() {
  const s=hbCalendarState;
  s.ownerStart=document.getElementById('hbOwnerBlockFrom')?.value||null;
  const through=document.getElementById('hbOwnerBlockThrough')?.value||null;
  s.ownerEnd=through?hbCalNext(through):null;
  hbCalRenderOwnerRange(false);hbCalDraw();
}
function hbCalRenderOwnerRange(syncInputs=true) {
  const s=hbCalendarState;
  const a=document.getElementById('hbOwnerBlockFrom');
  const b=document.getElementById('hbOwnerBlockThrough');
  const min=localDateISO(new Date());
  if(a){a.min=min;if(syncInputs)a.value=s.ownerStart||'';}
  if(b){b.min=min;if(syncInputs)b.value=s.ownerEnd?hbCalPrev(s.ownerEnd):'';}
  const btn=document.getElementById('hbOwnerBlockSave');
  if(btn){btn.disabled=s.busy||s.ownerSaving||!s.ownerStart||!s.ownerEnd||s.ownerEnd<=s.ownerStart;
    btn.innerHTML=s.ownerSaving?'Saving…':'<i class="fa-solid fa-calendar-xmark" aria-hidden="true"></i> Block selected dates';}
}
function hbCalRenderOwnerBlocks() {
  const s=hbCalendarState;
  const list=document.getElementById('hbOwnerDateBlockList');
  if(!list||s.context!=='owner')return;
  const blocks=s.ownerBlocks||[];
  list.replaceChildren();
  if(!blocks.length){
    const p=document.createElement('p');p.className='hb-owner-date-no-blocks';
    p.textContent='No dates manually blocked for this bed.';list.append(p);return;
  }
  for(const block of blocks){
    const row=document.createElement('div');row.className='hb-owner-date-block-row';
    const label=document.createElement('span');
    label.textContent=`${block.start_date} – ${hbCalPrev(block.end_date)}`;
    const open=document.createElement('button');open.type='button';
    open.dataset.hbOpenBlock=String(block.id);
    open.textContent='Open dates';
    open.disabled=s.ownerSaving;
    open.setAttribute('aria-label',`Open blocked dates ${label.textContent}`);
    row.append(label,open);list.append(row);
  }
  hbCalRenderOwnerRange();
}
function hbCalOwnerFeedback(message,isError=false){
  const node=document.getElementById('hbOwnerBlockFeedback');
  if(node){node.textContent=message;node.classList.toggle('is-error',isError);}
  if(isError && typeof showToast==='function')showToast(message,'error');
}
async function hbCalOwnerSaveBlock() {
  const s=hbCalendarState;
  if(s.context!=='owner'||s.ownerSaving)return;
  const start=s.ownerStart,end=s.ownerEnd,today=localDateISO(new Date());
  if(!start||!end||start<today||end<=start||end>new Date(Date.parse(`${today}T00:00:00Z`)+366*86400000).toISOString().slice(0,10)){
    hbCalOwnerFeedback('Choose a valid date range from today through the next 12 months.',true);return;
  }
  const inView=s.days.filter(day=>day.date>=start&&day.date<end);
  if(inView.some(day=>!['available','expected'].includes(day.status))){
    hbCalOwnerFeedback('That range includes occupied, reserved, or already blocked days. Choose available dates.',true);return;
  }
  if(!window.confirm(`Block ${start} through ${hbCalPrev(end)} for ${s.roomName}, ${s.bedSlot}?`))return;
  const snapshot={listingId:s.listingId,roomName:s.roomName,bedSlot:s.bedSlot};
  s.ownerSaving=true;hbCalRenderOwnerRange();
  try{
    if(HomeboundStore.configured){
      const {error}=await HomeboundStore.getClient().rpc('homebound_owner_block_dates',{
        p_listing_id:snapshot.listingId,p_room_name:snapshot.roomName,
        p_bed_slot:snapshot.bedSlot,p_start:start,p_end:end});
      if(error)throw error;
    }else{
      const records=hbCalDemoBlocks();
      const overlaps=records.some(b=>String(b.listing_id)===String(snapshot.listingId)&&
        b.room_name===snapshot.roomName&&b.bed_slot===snapshot.bedSlot&&
        b.start_date<end&&b.end_date>start);
      if(overlaps)throw Error('The selected dates overlap an existing block.');
      for(let d=start;d<end;d=hbCalNext(d)){
        const listing=dormsData.find(row=>String(row.id)===String(snapshot.listingId));
        const room=listing?.rooms.find(r=>r.name===snapshot.roomName);
        const bed=displayBedSlots(room).find(b=>b.id===snapshot.bedSlot);
        if(!bed || !['available','expected'].includes(hbCalBedStatus(bed,d,snapshot.listingId,snapshot.roomName).status))
          throw Error('A tenant or reservation conflicts with the selected dates.');
      }
      records.push({id:crypto.randomUUID(),listing_id:snapshot.listingId,
        room_name:snapshot.roomName,bed_slot:snapshot.bedSlot,
        start_date:start,end_date:end});
      hbCalWriteDemoBlocks(records);
    }
    hbCalOwnerFeedback('Dates blocked. Students will see them as unavailable.');
    s.ownerStart=null;s.ownerEnd=null;
    await hbCalLoad();
  }catch(error){hbCalOwnerFeedback(`Unable to block dates: ${error.message}`,true);
  }finally{s.ownerSaving=false;hbCalRenderOwnerBlocks();hbCalRenderOwnerRange();}
}
async function hbCalOwnerRemoveBlock(id) {
  const s=hbCalendarState;
  if(s.context!=='owner'||s.ownerSaving)return;
  const block=s.ownerBlocks.find(b=>String(b.id)===String(id));
  if(!block)return;
  if(!window.confirm(`Remove the manual block for ${block.start_date} through ${hbCalPrev(block.end_date)}? Existing occupied, reserved, or globally unavailable days will remain unavailable.`))return;
  s.ownerSaving=true;hbCalRenderOwnerRange();
  try{
    if(HomeboundStore.configured){
      const {data,error}=await HomeboundStore.getClient().rpc('homebound_owner_open_dates',{p_block_id:id});
      if(error)throw error;
      if(data!==true)throw Error('This block could not be removed.');
    }else hbCalWriteDemoBlocks(hbCalDemoBlocks().filter(b=>String(b.id)!==String(id)));
    hbCalOwnerFeedback('Selected date block removed. Existing tenants and reservations are unchanged.');
    await hbCalLoad();
  }catch(error){hbCalOwnerFeedback(`Unable to open dates: ${error.message}`,true);
  }finally{s.ownerSaving=false;hbCalRenderOwnerBlocks();hbCalRenderOwnerRange();}
}

// Refresh the visible calendar after navigating back to Homebound from another tab.
window.addEventListener('focus', () => {
  const ownerOpen=!document.getElementById('hbCalendarOwnerModal')?.classList.contains('hidden');
  const studentOpen=!document.getElementById('modalAdvanceReservation')?.classList.contains('hidden');
  if(ownerOpen||studentOpen)void hbCalLoad();
});