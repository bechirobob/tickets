const requireHere=require('module').createRequire(process.cwd()+'/package.json'), {chromium,webkit,devices,expect}=requireHere('@playwright/test'),qr=requireHere('qrcode'),fs=require('fs');
const {token,slug}=JSON.parse(fs.readFileSync('.wrangler/gate.json'));
const base='https://127.0.0.1:8791',device=process.argv[2],wk=device==='wk', marker=process.argv[3], [k,o]=process.argv[4],dir='/tmp/'+marker+'-'+device;
fs.mkdirSync(dir,{recursive:true});
(async()=>{
const browser=await (wk?webkit:chromium).launch(!wk&&!process.env.CI?{executablePath:'/usr/bin/chromium'}:{});
try{
const ctx=await browser.newContext({...devices[wk?'iPhone 13':'Pixel 7'],ignoreHTTPSErrors:true,serviceWorkers:'block'});
await ctx.addCookies([{name:'bct_staff',value:token,url:base,httpOnly:true,sameSite:'Strict'}]);
const p=await ctx.newPage();p.setDefaultTimeout(12000);
p.on('pageerror',e=>console.log('pageerror',e.message.slice(0,100)));
await p.addInitScript(src=>{
Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{getUserMedia:async()=>{
const c=document.createElement('canvas');c.width=640;c.height=480;c.style='position:fixed;left:-1000px';document.body.appendChild(c);
const x=c.getContext('2d'),im=new Image();im.src=src;await im.decode();
function draw(){x.fillStyle='#fff';x.fillRect(0,0,640,480);if(window.qrVisible)x.drawImage(im,200,120,240,240)}
draw();const stream=c.captureStream(12);const t=setInterval(()=>{if(stream.getVideoTracks()[0]?.readyState==='ended'){clearInterval(t);c.remove()}else draw()},85);return stream;
}}});
},await qr.toDataURL('BCT:'+k.repeat(16),{width:240}));
const snap=async name=>{await p.waitForTimeout(200);await p.screenshot({path:dir+'/'+name+'.png',fullPage:true,scale:'css'});console.log(name,await p.locator('.scan-surface').getAttribute('class'),await p.locator('.scan-surface button').evaluateAll(es=>es.map(e=>e.getBoundingClientRect().bottom)),await p.evaluate(()=>[innerWidth,innerHeight,document.documentElement.scrollWidth]))};
const button=name=>p.getByRole('button',{name,exact:true}),code=async s=>{await p.getByLabel('Ticket code',{exact:true}).fill('BCT-'+s.repeat(16));await button('Check').click()};
await p.goto(base+'/scan/app?event='+slug);
if(process.env.STYLE)await p.addStyleTag({path:process.env.STYLE});
await expect(p.locator('h1')).toHaveText('Shuko Clubhouse 2000s Night');await expect(p.locator('.scanner-event select option')).toHaveCount(1);
await expect(p.getByText('Door list saved',{exact:false})).toBeVisible();
expect((await ctx.request.get(base+'/api/admin/check-in?eventSlug=rsvp-browser&manifest=1')).status()).toBe(403);
await snap('ready');await button('Start camera').click();const v=p.locator('video');await expect.poll(()=>v.evaluate(el=>el.readyState)).toBeGreaterThanOrEqual(2);await snap('camera');
await p.evaluate(()=>window.qrVisible=true);
await expect(p.locator('.scan-surface--valid')).toBeVisible();await snap('valid');
await button('Scan next ticket').click();await expect(p.locator('.scan-surface--duplicate')).toBeVisible();await p.evaluate(()=>window.qrVisible=false);await snap('duplicate');
for(const [s,m] of [['C','wrong_event'],['D','invalid'],['E','invalid'],['2','invalid']]){await code(s);await expect(p.locator('.scan-surface--'+m)).toBeVisible();console.log(s,await p.locator('.scan-surface > p').innerText())}
await snap('invalid');await ctx.setOffline(true);await code(o);await expect(p.locator('.scan-surface--offline_saved')).toBeVisible();await snap('pending');await code(o);await expect(p.locator('.scan-surface--duplicate')).toBeVisible();
await ctx.setOffline(false);await expect(p.locator('.scanner-header p')).toContainText('0 waiting · 0 to review',{timeout:22000});
await code(o);await expect(p.locator('.scan-surface--duplicate')).toBeVisible();console.log('synced, duplicate confirmed');
await p.goto(base+'/scan?event='+slug);if(process.env.STYLE)await p.addStyleTag({path:process.env.STYLE});
await p.getByLabel('Find a guest or purchase').fill('Demo Guest '+k);await button('Find').click();await expect(p.locator('.gate-search article').first()).toContainText('Demo Guest '+k);await snap('lookup');
}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
