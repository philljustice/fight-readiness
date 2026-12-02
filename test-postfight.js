// Post-fight injury check-in (first open after fight day) and tick-to-clear hold.
const assert=require('assert'),vm=require('vm'),fs=require('fs'),{parseHTML}=require('linkedom');
const FILES=['recovery.js','scoring.js','reminders.js','profile.js','insights.js','weightplan.js','early.js','cheat.js','weekly.js','report.js','coachreport.js','push.js','tutorial.js','recovery-ui.js','fightday.js','postfight.js','fightweek.js','photo.js','setuphub.js','maint.js','app.js'];
function boot(seed,now='2026-11-06T12:00:00-05:00'){
 const {window}=parseHTML(fs.readFileSync('index.html','utf8'));
 const UnitDate=class extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return Date.parse(now);}};
 const storage=new Map([['fightReady.v1',JSON.stringify(seed)]]);
 const ctx={console,document:window.document,navigator:{userAgent:'Unit'},location:{href:'http://unit.test/index.html?nosplash',search:'?nosplash',protocol:'http:',origin:'http://unit.test',pathname:'/index.html'},localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},sessionStorage:{getItem:()=>null,setItem(){}},URL,URLSearchParams,Date:UnitDate,Math,JSON,Intl,Blob,structuredClone,TextEncoder,TextDecoder,setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,requestAnimationFrame:()=>0,cancelAnimationFrame(){},matchMedia:()=>({matches:true}),history:{pushState(){},replaceState(){},state:null},alert(){},confirm:()=>false,scrollTo(){},scrollBy(){},addEventListener(){},removeEventListener(){},performance:{now:()=>0},innerHeight:852,innerWidth:393};
 ctx.Event=window.Event;ctx.window=ctx;ctx.globalThis=ctx;ctx.document.defaultView=ctx;ctx.HTMLElement=window.HTMLElement;window.HTMLElement.prototype.scrollIntoView=function(){};window.HTMLElement.prototype.focus=function(){};
 const c=vm.createContext(ctx);for(const f of FILES)vm.runInContext(fs.readFileSync(f,'utf8'),c,{filename:f});
 return {c,doc:ctx.document,run:s=>vm.runInContext(s,c),storage};
}
const day=(d,i)=>{const x=new Date(d+'T12:00');x.setDate(x.getDate()+i);return x.toISOString().slice(0,10);};
const full=(date,extra={})=>Object.assign({date,v:2,sessions:[],context:{mode:'camp'},nutrition:true,training:true,family:true,sleep:8,screen:1,weight:'',notes:'',energy:4,soreness:4,stress:4,mood:4,sleepq:4,motivation:4,appetite:4,hydration:2,injury:'none',ill:false},extra);
const base=(fightDate,opts={})=>({fighter:'UNIT',startDate:'2026-10-20',profile:{name:'UNIT',discipline:'MMA',fightDate,targetWeight:'',schedule:{days:Array(7).fill({n:1,labels:['Pads','']})}},
 entries:Array.from({length:16},(_,i)=>full(day('2026-10-20',i))),weeks:[{start:'2026-11-02',days:[]}],weekIdx:0,params:{},reminders:{morning:'07:00',evening:'21:00',untilDone:true},tutorial:'skipped',
 recovery:{bouts:fightDate?[{id:'b1',fightDate,status:'scheduled',recoveryDays:7,campStart:'2026-10-20'}]:[],holds:[],reviews:{},goals:[],events:[],camps:[],style:'gentle',maintenance:{sessions:4}},...opts});

// 1. First login after fight day shows the check-in; fight day itself does not.
let a=boot(base('2026-11-05'));
a.run("show('dash')");
assert.ok(a.doc.querySelector('#pfCheckCard')&&a.doc.querySelector('#fdCheck'),'check-in on first open after fight day');
assert.ok(a.doc.querySelector('#pfCheckCard').textContent.includes('After the fight'));
assert.ok(a.doc.querySelector('#pfCheckCard').textContent.includes('2026-11-05'));
assert.deepEqual([...a.doc.querySelectorAll('#pfCheckCard [data-fdq]')].map(x=>x.dataset.fdq),['injury','concussion','pain','ill'],'four questions in order');
assert.ok(a.doc.querySelector('#pfCheckCard').textContent.includes('Concussion?'));
assert.equal(a.run("PostFight.due()"),'2026-11-05');
a.run("show('log')");
assert.ok(a.doc.querySelector('#pfCheckCard'),'check-in also on the Log page');

const fd=boot(base('2026-11-05'),'2026-11-05T12:00:00-05:00');
fd.run("show('dash')");
assert.ok(!fd.doc.querySelector('#pfCheckCard')&&!fd.doc.querySelector('#fdCheck'),'not asked on fight day');
assert.equal(fd.run("PostFight.due()"),'');

// 2. Already-answered fight-day check-in (legacy M1 data) is not asked again, and no hold is invented.
let legacy=base('2026-11-05');
legacy.entries.push(full('2026-11-05',{fightDay:true,fightCheck:{injury:true,injuryNote:'Left knee sore since Tuesday',pain:false,ill:false},sessions:[]}));
a=boot(legacy);
a.run("show('dash')");
assert.ok(!a.doc.querySelector('#pfCheckCard'),'already-answered check-in is not repeated');
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),false,'no retroactive hold from a pre-existing yes');

// 3. Yes + details starts a recovery hold; tick clears only that hold.
a=boot(base('2026-11-05'));
a.run("show('dash')");
a.run("document.querySelector('[data-fdq=\"injury\"] [data-val=\"1\"]').click()");
assert.ok(a.doc.querySelector('#fdn_injury'),'yes opens a detailed report field');
assert.equal(a.run("S.entries.find(x=>x.date==='2026-11-05').fightCheck.injury"),true);
a.run("Object.assign(S.entries.find(x=>x.date==='2026-11-05').fightCheck,{injuryNote:'Left knee sore from the fight',concussion:false,pain:false,ill:false}); PostFight.syncHold('2026-11-05'); show('dash')");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),true,'injury yes starts a hold');
assert.ok(a.doc.querySelector('#pfHoldCard').textContent.includes('injury, concussion or pain'));
assert.ok(a.run("S.recovery.holds.some(h=>Recovery.isPostFightHold(h)&&!Recovery.isCleared(h))"));
assert.ok(a.doc.querySelector('#pfHoldCard'),'clearance tick box is shown');
assert.ok(a.doc.querySelector('#pfCleared'));
a.run("document.querySelector('#pfCleared').checked=true; document.querySelector('#pfCleared').dispatchEvent(new Event('change',{bubbles:true}))");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),false,'tick clears the post-fight hold');
assert.ok(a.run("S.recovery.holds.every(h=>Recovery.isCleared(h,today()))"));
assert.ok(a.doc.body.textContent.includes('Cleared to train')||a.doc.querySelector('#pfHoldCard').textContent.includes('cleared'),'confirmation after the tick');

// 4. All-no answers do not start a hold; cancelled bouts are not asked.
a=boot(base('2026-11-05'));
a.run("show('dash')");
a.run("document.querySelector('[data-fdq=\"injury\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"concussion\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"pain\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"ill\"] [data-val=\"0\"]').click()");
assert.equal(a.run("Insights.fightCheckMissing(S.entries.find(x=>x.date==='2026-11-05'))"),false);
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),false,'all-no does not start a hold');
assert.ok(!a.doc.querySelector('#pfHoldCard'));

const cancelled=base('2026-11-05');
cancelled.recovery.bouts[0].status='cancelled';
a=boot(cancelled);
a.run("show('dash')");
assert.equal(a.run("PostFight.due()"),'','cancelled bout is not asked');

// 5. Athlete tick does not clear a clinician/commission hold.
a=boot(base('2026-11-05'));
a.run("show('dash')");
a.run("Object.assign((S.entries.find(x=>x.date==='2026-11-05')||(upsert([Object.assign(blankOr(null,'2026-11-05'),{fightCheck:{}})]),S.entries.find(x=>x.date==='2026-11-05'))).fightCheck,{injury:true,injuryNote:'Ribs',concussion:false,pain:false,ill:false,v:2}); PostFight.syncHold('2026-11-05'); Recovery.addHold(S.recovery,today(),'Head impact concern','athlete review'); show('dash')");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),true);
a.run("PostFight.clear()");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),true,'clinician-style hold remains');
assert.ok(a.run("S.recovery.holds.filter(h=>Recovery.isPostFightHold(h)).every(h=>Recovery.isCleared(h,today()))"));
assert.ok(a.run("S.recovery.holds.some(h=>!Recovery.isPostFightHold(h)&&!Recovery.isCleared(h,today()))"));

// 6. Still asked days later; camp coach report includes the answers; help mentions the new flow.
a=boot(base('2026-11-05'),'2026-11-10T12:00:00-05:00');
assert.equal(a.run("PostFight.due()"),'2026-11-05','still due several days later');
a.run("show('dash')");
assert.ok(a.doc.querySelector('#pfCheckCard'));
a.run("Object.assign((S.entries.find(x=>x.date==='2026-11-05')||(upsert([blankOr(null,'2026-11-05')]),S.entries.find(x=>x.date==='2026-11-05'))),{fightCheck:{injury:true,injuryNote:'Left knee sore from the fight',pain:false,ill:false}});");
assert.ok(a.run("FightDay.checkLines().some(l=>l.includes('Post-fight check-in')&&l.includes('YES — Left knee'))"));
const report=a.run("CoachReport.html(coachReportData())");
assert.ok(report.includes('Post-fight check-in'),'check-in is in the camp coach report HTML');
assert.ok(report.includes('Left knee'),'answers reach the camp coach report');
a.run("show('help')");
assert.ok(a.doc.body.textContent.includes('injury question is not asked on fight day'));
assert.ok(a.doc.body.textContent.includes('I am cleared to train again'));
assert.ok(a.doc.body.textContent.includes('concussion'));
assert.ok(a.doc.body.textContent.includes('does not pause training'));

// 6b. Illness yes alone is recorded but does not pause training; concussion yes does, and the hold card wording covers it.
a=boot(base('2026-11-05'));
a.run("show('dash')");
a.run("document.querySelector('[data-fdq=\"injury\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"concussion\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"pain\"] [data-val=\"0\"]').click()");
a.run("document.querySelector('[data-fdq=\"ill\"] [data-val=\"1\"]').click()");
assert.ok(a.doc.querySelector('#fdn_ill'),'illness yes needs a description');
a.run("S.entries.find(x=>x.date==='2026-11-05').fightCheck.illNote='Stomach bug after the fight'; PostFight.syncHold('2026-11-05'); show('dash')");
assert.equal(a.run("Insights.fightCheckMissing(S.entries.find(x=>x.date==='2026-11-05'))"),false);
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),false,'illness alone does not start a hold');
assert.ok(!a.doc.querySelector('#pfHoldCard'));
assert.ok(a.run("FightDay.checkLines().some(l=>/Feeling ill: YES — Stomach bug/.test(l))"),'illness reaches the coach lines');
const illReport=a.run("CoachReport.html(coachReportData())");
assert.ok(illReport.includes('Feeling ill')&&illReport.includes('Stomach bug'),'illness is in the camp coach report');

a=boot(base('2026-11-05'));
a.run("show('dash')");
a.run("document.querySelector('[data-fdq=\"concussion\"] [data-val=\"1\"]').click()");
a.run("Object.assign(S.entries.find(x=>x.date==='2026-11-05').fightCheck,{concussionNote:'Head hit in round two',injury:false,pain:false,ill:false}); PostFight.syncHold('2026-11-05'); show('dash')");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),true,'concussion yes starts a hold');
assert.ok(a.doc.querySelector('#pfHoldCard').textContent.includes('You reported an injury, concussion or pain from the fight'));
assert.ok(a.run("FightDay.checkLines().some(l=>/Concussion: YES — Head hit/.test(l))"));

a=boot(base('2026-11-05'));
a.run("Object.assign((S.entries.find(x=>x.date==='2026-11-05')||(upsert([blankOr(null,'2026-11-05')]),S.entries.find(x=>x.date==='2026-11-05'))),{fightCheck:{injury:false,concussion:false,pain:true,painNote:'Rib sore from a body shot',ill:false,v:2}}); PostFight.syncHold('2026-11-05');");
assert.equal(a.run("Recovery.restricted(S.recovery,today())"),true,'pain yes starts a hold');

// 7. Old saved data without fightCheck still loads.
a=boot({...base('2026-12-20'),fightPrep:undefined});
a.run("show('dash');show('log');show('setup');show('report');show('help')");
assert.equal(a.run("APP_VERSION"),'fr-v62');

console.log('Post-fight check-in with concussion, hold rules, clearance, coach report and help text pass');
