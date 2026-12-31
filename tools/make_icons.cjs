// Draws the app icon in every size: `node tools/make_icons.cjs icons` (needs Playwright).
// A pair of quavers that is also two Ts, with cassette reels for note heads.
const {chromium}=require('playwright'),fs=require('fs');
const K='#18181B',B='#2563EB',C='#FAF6EE',L='#BEF264',P='#FF5C8A';
const reel=(x,y,r,f,simple)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${f}" stroke="${K}" stroke-width="14"/>`+(simple?'':[0,60,120].map(a=>`<path d="M${x} ${y-r+14}V${y+r-14}" stroke="${K}" stroke-width="9" transform="rotate(${a+30} ${x} ${y})"/>`).join(''))+`<circle cx="${x}" cy="${y}" r="${r*(simple?.36:.34)}" fill="${K}"/>`;
// one shape: a beam and two stems, which is both a pair of quavers and a double T
const tt='M106 142L428 95V165L382 171.700V330H328V179.600L218 195.700V354H164V203.500L106 212Z';
const mark=(s)=>`<path d="${tt}" transform="translate(14 14)" fill="${K}" stroke="${K}" stroke-width="14" stroke-linejoin="round"/><circle cx="182" cy="376" r="69" fill="${K}"/><circle cx="346" cy="352" r="69" fill="${K}"/><path d="${tt}" fill="${C}" stroke="${K}" stroke-width="14" stroke-linejoin="round"/>`+reel(170,364,62,L,s)+reel(334,340,62,P,s);
const svg=(bg,g)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${bg}${g}</svg>\n`;
const fit=(k,g)=>`<g transform="translate(256 256) scale(${k}) translate(-270 -266)">${g}</g>`;
const full=`<path fill="${B}" d="M0 0h512v512H0z"/>`, round=`<rect x="10" y="10" width="492" height="492" rx="104" fill="${B}" stroke="${K}" stroke-width="20"/>`;
const out={ 'icon.svg':svg(round,fit(1.06,mark())), 'tab.svg':svg(round,fit(1.16,mark(1))) };
const touch=svg(full,fit(1.1,mark())), mask=svg(full,fit(.93,mark()));
const dir=process.argv[2];
(async()=>{const b=await chromium.launch(),p=await b.newPage();
for(const f in out)fs.writeFileSync(dir+'/'+f,out[f]);
for(const [f,s,n] of [['icon-192.png',out['icon.svg'],192],['icon-512.png',out['icon.svg'],512],['maskable-192.png',mask,192],['maskable-512.png',mask,512],['apple-touch-icon.png',touch,180],['tab-32.png',out['tab.svg'],32]]){
await p.setViewportSize({width:n,height:n});await p.setContent(`<style>*{margin:0}svg{display:block;width:${n}px}</style>`+s);await p.screenshot({path:dir+'/'+f,omitBackground:true})}
await b.close()})()
