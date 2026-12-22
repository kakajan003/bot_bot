"use strict";
// Canlı takip: oluşan mum, saniye sayacı ve anlık oylama. index.html'den sonra yüklenir.
// 11 oylamacı ve kırılım kuralı oradaki oyla(), karari(), kirilim() ile hesaplanır; burada yalnızca veri canlı tutulur.
// Mumlar hep sitenin seçtiği tek borsadan gelir: iki borsanın fiyat farkı (%0,1) bile oyları değiştirir.

const COINLER = ["BTC","ETH"], SURELER = [10,30,60];
const SUSMA = 5000;       // soket bu kadar (ms) susarsa son mumlar normal istekle alınır
const KOPMA = 10000;      // bu kadar susan soket kapatılıp yeniden açılır
const ESKI = 15;          // veri bundan (sn) eskiyse anlık karar gösterilmez
const ISTEK_ARASI = 4000;
const DONUS = 300000;     // başka borsaya düşüldüyse Binance bu arayla yeniden denenir: 11 oylamacının tümü yalnızca onda çalışır

const canli = {};         // coin -> m: kapanmış mumlar, son: oluşan mum, resmi: borsanın kaydından alınan son mumun zamanı
for(const c of COINLER) canli[c] = {kaynak:null, m:[], adet:0, son:null, veri:0, resmi:0, onay:0, istek:0, mesgul:false, hata:0, yenile:false,
  df:null, dfIstek:0, dfGeldi:false, fn:null, fnIstek:0, fnGeldi:false, ilkAn:0, endeks:null};
let dilim = 1, anlikH = 10, parmak = null, kirli = true, sonSaniye = 0, ekrandaki = null, sonDonus = Date.now(), uyanis = Date.now();

// ---------- saat: borsaların saati, telefonunki birkaç saniye şaşsa da sayaç doğru kalır ----------
let saatFarki = [];
function saat(ms){
  if(!isFinite(ms)) return;
  saatFarki.push((ms-Date.now())/1000);
  if(saatFarki.length>50) saatFarki.shift();
}
const simdi = () => Date.now()/1000 + (saatFarki.length ? Math.max(...saatFarki) : 0);   // en az gecikmiş mesaj en doğrusu
const dakika = sn => Math.floor(sn/60)*60;

// ---------- canlı akışlar ----------
const coinBul = ad => /^(btc|xbt)/i.test(ad) ? "BTC" : /^eth/i.test(ad) ? "ETH" : null;
const AKIS = {
  Binance: {
    url: ["wss://data-stream.binance.vision","wss://stream.binance.com:443"].map(h=>h+"/stream?streams="
      + ["btcusdt","ethusdt"].map(s=>`${s}@kline_1m/${s}@miniTicker`).join("/")),
    oku(m){
      const d = m.data; if(!d) return;
      saat(d.E);
      if(d.e==="kline") mumGeldi("Binance", coinBul(d.s), {t:d.k.t/1000,o:+d.k.o,h:+d.k.h,l:+d.k.l,c:+d.k.c,v:+d.k.v,tb:+d.k.V});
      else if(d.e==="24hrMiniTicker") fiyatGeldi("Binance", coinBul(d.s), +d.c, d.E/1000);   // mum 2 sn'de, fiyat her saniye gelir
    }
  },
  Coinbase: {
    url: ["wss://ws-feed.exchange.coinbase.com"],
    abone: {type:"subscribe",product_ids:["BTC-USD","ETH-USD"],channels:["matches","heartbeat"]},
    oku(m){
      saat(Date.parse(m.time));
      if(m.type==="match") islemGeldi("Coinbase", coinBul(m.product_id), +m.price, +m.size, Date.parse(m.time)/1000);
    }
  },
  OKX: {
    url: ["wss://ws.okx.com:8443/ws/v5/business"],
    abone: {op:"subscribe",args:["BTC-USDT","ETH-USDT"].map(instId=>({channel:"candle1m",instId}))},
    ping: "ping",
    oku(m){ if(m.data) for(const k of m.data) mumGeldi("OKX", coinBul(m.arg.instId), SATIR.OKX(k)); }
  },
  Kraken: {
    url: ["wss://ws.kraken.com/v2"],
    abone: {method:"subscribe",params:{channel:"ohlc",symbol:["BTC/USD","ETH/USD"],interval:1}},
    oku(m){
      if(m.channel!=="ohlc") return;
      if(m.type==="update") saat(Date.parse(m.timestamp));
      for(const k of m.data) mumGeldi("Kraken", coinBul(k.symbol),
        {t:Date.parse(k.interval_begin)/1000,o:k.open,h:k.high,l:k.low,c:k.close,v:k.volume,tb:null});
    }
  },
  MEXC: {
    url: ["wss://contract.mexc.com/edge"],
    abone: COINLER.map(c=>({method:"sub.index.price",param:{symbol:c+"_USDT"},gzip:false})),
    ping: JSON.stringify({method:"ping"}),
    oku(m){
      if(m.channel!=="push.index.price" || !(+m.data.price>0)) return;
      const c = coinBul(m.data.symbol);
      saat(m.ts); this.gelen[c] = true;
      canli[c].endeks = {p:+m.data.price, an:Date.now()};
    }
  }
};
const akisAdi = ad => ad==="MEXC" ? "Canlı endeks" : "Canlı mum";

function baglan(ad){
  const a = AKIS[ad];
  a.gerek = true;
  clearTimeout(a.tekrar);
  if(a.ws || document.hidden) return;
  a.bas = a.an = Date.now(); a.gelen = {}; a.calisti = false; a.deneme = a.deneme || 0;
  let ws;
  try{ ws = new WebSocket(a.url[Math.max(0,a.deneme-1) % a.url.length]); }catch(e){ return koptu(ad); }
  a.ws = ws;
  ws.onopen = () => {
    if(a.ws!==ws) return;
    for(const x of [].concat(a.abone||[])) ws.send(JSON.stringify(x));
    if(a.ping) a.nabiz = setInterval(()=>{ if(ws.readyState===1) ws.send(a.ping); }, 15000);
  };
  ws.onmessage = e => {
    if(a.ws!==ws) return;
    try{ a.oku(JSON.parse(e.data)); }catch(x){ return; }   // "pong" ya da tanınmayan mesaj: canlılık sayılmaz
    a.an = Date.now();
    if(!a.calisti && Object.keys(a.gelen).length){ a.calisti = true; a.deneme = 0; isaretle(akisAdi(ad), ad, true); }
  };
  ws.onclose = () => { if(a.ws===ws) koptu(ad); };
}
function birak(ad, gerek=false){
  const a = AKIS[ad], ws = a.ws;
  a.gerek = gerek;
  clearInterval(a.nabiz); clearTimeout(a.tekrar);
  a.ws = null;
  if(ws) ws.close();
}
function koptu(ad){
  const a = AKIS[ad];
  birak(ad, true);
  a.deneme++;
  if(a.deneme>1) isaretle(akisAdi(ad), ad, false);
  a.tekrar = setTimeout(()=>baglan(ad), Math.min(1000*2**(a.deneme-1), 15000));
}
const sonSes = (a, veri) => veri ? a.an : a.bas;   // veri getirmeyen bağlantının kalp atışı sayılmaz
const sessiz = (ad, c) => !AKIS[ad].ws || Date.now()-sonSes(AKIS[ad], AKIS[ad].gelen[c]) > SUSMA;

// ---------- gelen veriyi muma yaz ----------
function kapat(d){
  d.m.push(d.son); d.son = null;
  if(d.m.length>d.adet) d.m.shift();
}
function mumGeldi(kaynak, c, x){
  const d = canli[c];
  if(!d || d.kaynak!==kaynak || !d.m.length || !(x.c>0)) return;
  if(d.son && x.t>d.son.t) kapat(d);
  const son = d.m[d.m.length-1];
  if(x.t>son.t){ if(!d.son || x.t>=d.son.t) d.son = x; }
  else {   // yeni kapanmış mumun geç gelen son hâli
    const i = d.m.length-1-Math.round((son.t-x.t)/60);
    if(d.m[i] && d.m[i].t===x.t) d.m[i] = x;
  }
  AKIS[kaynak].gelen[c] = true;
  d.veri = Date.now(); kirli = true;
}
function fiyatGeldi(kaynak, c, p, sn){
  const d = canli[c];
  if(!d || d.kaynak!==kaynak || !(p>0) || !d.son || d.son.t!==dakika(sn)) return;
  d.son = {...d.son, c:p, h:Math.max(d.son.h,p), l:Math.min(d.son.l,p)};
  d.veri = Date.now(); kirli = true;
}
function islemGeldi(kaynak, c, p, v, sn){   // mum yayınlamayan borsa: işlemlerden mum kur
  const d = canli[c], t = dakika(sn);
  if(!d || !d.m.length) return;
  const son = d.son || d.m[d.m.length-1], s = son.t===t ? son : d.m[d.m.length-1].t===t ? d.m[d.m.length-1] : null;   // geç gelen işlem kapanmış muma eklenir
  if(s) mumGeldi(kaynak, c, {...s, h:Math.max(s.h,p), l:Math.min(s.l,p), c:p, v:s.v+v});
  else if(t>son.t) mumGeldi(kaynak, c, {t,o:p,h:p,l:p,c:p,v,tb:null});
}

// ---------- normal istekler: geçmiş, dakikalık doğrulama, soket yokken yedek ----------
const SON_MUM = {   // son n mum, oluşan dahil, eskiden yeniye
  Binance: async (c,n) => {
    for(const h of BINANCE){ try{ return (await al(`${h}/api/v3/klines?symbol=${SEMBOL[c].binance}&interval=1m&limit=${n}`)).map(SATIR.Binance); }catch(e){} }
    throw new Error("Binance yok");
  },
  Coinbase: async (c,n) => {
    const s = dakika(simdi());
    return (await al(`https://api.exchange.coinbase.com/products/${SEMBOL[c].coinbase}/candles?granularity=60&start=${s-(n-1)*60}&end=${s}`)).map(SATIR.Coinbase).reverse();
  },
  OKX: async (c,n) => {
    const d = await al(`https://www.okx.com/api/v5/market/candles?instId=${SEMBOL[c].okx}&bar=1m&limit=${n}`);
    if(d.code!=="0") throw new Error("OKX yok");
    return d.data.map(SATIR.OKX).reverse();
  },
  Kraken: async (c,n) => {
    const d = await al(`https://api.kraken.com/0/public/OHLC?pair=${SEMBOL[c].kraken}&interval=1&since=${dakika(simdi())-n*60}`);
    return d.result[Object.keys(d.result).find(k=>k!=="last")].map(SATIR.Kraken);
  }
};
async function yukle(c){   // geçmiş, sitenin kendi kaynak sırasıyla
  const d = canli[c];
  d.yenile = false;
  const o = await mumlar(c);
  const m = o.mumlar.filter(x=>x.t<dakika(simdi()));
  Object.assign(d, {kaynak:o.kaynak, m, adet:o.mumlar.length, son:null, resmi:m[m.length-1].t, onay:0, veri:Date.now()});
  kirli = true;
  for(const ad in SON_MUM) if(!COINLER.some(x=>canli[x].kaynak===ad)) birak(ad);
  baglan(o.kaynak);
}
async function tamamla(c){   // kapanan mumları borsanın kaydıyla doğrular, eksik dakikaları doldurur
  const d = canli[c], kaynak = d.kaynak, dk = dakika(simdi());
  const n = Math.round((dk-d.resmi)/60)+4;   // son resmî mumdan beri ne eksikse
  if(n>300){ delete onbellek[c]; return yukle(c); }
  const l = (await SON_MUM[kaynak](c, n)).filter(x=>x.c>0);
  if(d.kaynak!==kaynak || !l.length) return;
  const olusan = l.find(x=>x.t===dk), hepsi = new Map(d.m.map(x=>[x.t,x]));
  if(d.son && d.son.t<dk){ hepsi.set(d.son.t, d.son); d.son = null; }
  for(const x of l) if(x.t<dk){ hepsi.set(x.t, x); d.resmi = Math.max(d.resmi, x.t); }
  d.m = [...hepsi.values()].sort((a,b)=>a.t-b.t).slice(-d.adet);
  if(d.resmi>=dk-60 && d.onay<dk){ d.onay = dk; if(c===coin) kirilimCiz(d.m); }
  if(olusan && dk>d.m[d.m.length-1].t){
    const s = d.son;   // açılış sabittir, gerisi yalnızca büyür; soket çalışıyorsa son fiyat onunkidir
    if(!s || sessiz(kaynak, c)) d.son = olusan;
    else if(s.t===dk) d.son = {...(olusan.v>s.v ? olusan : s), o:olusan.o, h:Math.max(s.h,olusan.h), l:Math.min(s.l,olusan.l), c:s.c};
  }
  d.veri = Date.now(); kirli = true;
}
function bakim(c, sn){
  const d = canli[c], t = Date.now();
  if(d.mesgul || t-d.istek<ISTEK_ARASI) return;
  let is = null;
  if(!d.m.length || d.hata>4 || d.yenile) is = () => { delete onbellek[c]; return yukle(c); };
  else if(sessiz(d.kaynak, c) || (d.onay<dakika(sn) && sn>=dakika(sn)+2)) is = () => tamamla(c);
  if(!is) return;
  d.mesgul = true; d.istek = t;
  is().then(()=>{ d.hata = 0; }, ()=>{ d.hata++; }).finally(()=>{ d.mesgul = false; });
}
function binanceyeDon(){
  if(Date.now()-sonDonus<DONUS || COINLER.every(c=>canli[c].kaynak==="Binance")) return;
  sonDonus = Date.now();
  SON_MUM.Binance("BTC",1).then(()=>{ for(const c of COINLER) canli[c].yenile = canli[c].kaynak!=="Binance"; }, ()=>{});
}
function yanVeri(c){   // emir defteri 5 sn'de, fonlama dakikada bir
  const d = canli[c], t = Date.now();
  if(t-d.dfIstek>5000){
    d.dfIstek = Infinity;
    defter(c, d.df && d.df.kaynak).then(r=>{ if(r) d.df = {...r, an:Date.now()}; }).finally(()=>{ d.dfIstek = Date.now(); d.dfGeldi = true; });
  }
  if(t-d.fnIstek>60000){
    d.fnIstek = Infinity;
    fonlama(c, d.fn && d.fn.kaynak).then(r=>{ if(r) d.fn = {...r, an:Date.now()}; }).finally(()=>{ d.fnIstek = Date.now(); d.fnGeldi = true; });
  }
}
const yanSifirla = c => Object.assign(canli[c], {dfIstek:0, dfGeldi:false, fnIstek:0, fnGeldi:false, ilkAn:0});
function toplandi(c){   // karar, 11 oylamacının verisi gelince gösterilir; cevap vermeyen kaynak en çok 8 sn beklenir
  const d = canli[c];
  d.ilkAn = d.ilkAn || Date.now();
  return (d.dfGeldi && d.fnGeldi && canli[c==="BTC"?"ETH":"BTC"].m.length>0) || Date.now()-d.ilkAn>8000;
}
const taze = (x, sn) => x && Date.now()-x.an<sn*1000 ? x : null;

// ---------- ekran ----------
const canliFmt = x => fmt(x, x>5000 ? 1 : 2);
const sureYaz = sn => sn<=60 ? `${sn} sn` : `${Math.floor(sn/60)}:${String(sn%60).padStart(2,"0")}`;
const isaretli = (x,d) => (x>0?"+":x<0?"−":"") + fmt(Math.abs(x),d);
const degisim = (x,ek) => `<span class="${x>0?"up":x<0?"dn":"mut"}">${x>0?"▲":x<0?"▼":""} %${fmt(Math.abs(x)*100,2)}</span> <span class="sm mut">${ek}</span>`;
function yaz(id, metin){ const e = $(id); if(e.textContent!==metin) e.textContent = metin; }
function yazHtml(id, metin){ const e = $(id); if(e.son!==metin){ e.son = metin; e.innerHTML = metin; } }
const goruntu = d => d.son ? d.m.concat(d.son) : d.m;   // "mum şu an kapansaydı"
function yas(c){   // son verinin yaşı, sn
  const d = canli[c], a = AKIS[d.kaynak];
  if(!d.m.length) return Infinity;
  return Math.max(0, Date.now()-Math.max(d.veri, a.ws && a.gelen[c] ? a.an : 0))/1000;
}
function durumCiz(sn){
  const y = yas(coin), iyi = y<=SUSMA/1000+1, yok = y===Infinity ? canli[coin].hata>0 : y>60 && Date.now()-uyanis>10000;
  $("nokta").className = "dot " + (iyi ? "iyi" : yok ? "kotu" : "orta");
  yaz("durum", iyi ? "Canlı "+new Date(sn*1000).toLocaleTimeString("tr-TR",{hour:"2-digit",minute:"2-digit",second:"2-digit"})
    : yok ? "Bağlantı yok" : y===Infinity ? "Yükleniyor" : y>60 ? "Bağlanıyor" : `${Math.floor(y)} sn gecikme`);
}
function sayacCiz(sn){
  const toplam = dilim*60, gecen = Math.floor(sn)%toplam;
  yaz("gecen", sureYaz(gecen)); yaz("kalan", sureYaz(toplam-gecen));
  $("kalanCubuk").style.width = (sn%toplam)/toplam*100+"%";
}
function piyasaCiz(){
  for(const c of COINLER){
    const m = goruntu(canli[c]), n = m.length;
    if(!n) continue;
    yaz("fiyat"+c, canliFmt(m[n-1].c));
    const gun = m[Math.max(0,n-1440)];
    yazHtml("gun"+c, m[n-1].t-gun.t>=1430*60 ? degisim(m[n-1].c/gun.o-1, "24 saat") : "");
    const g = m.slice(-1440).filter((x,i,l)=>(l.length-1-i)%30===0).map(x=>x.c), alt = Math.min(...g), fark = Math.max(...g)-alt || 1;
    $("cizgi"+c).setAttribute("d", g.map((v,i)=>`${i?"L":"M"}${(i/(g.length-1)*100).toFixed(1)} ${(38-(v-alt)/fark*36).toFixed(1)}`).join(""));
  }
}
const SAG = 66, HACIM = 40, UST = 12, EKSEN = 24;
function grafikCiz(m, sn){
  const svg = $("grafik"), W = svg.clientWidth, H = svg.clientHeight;
  if(!W) return;
  const sayi = Math.floor((W-SAG)/9), l = topla(m.slice(-(sayi+1)*dilim), dilim, true).slice(-sayi);
  const bw = (W-SAG)/sayi, taban = H-EKSEN-HACIM-8, fiyat = l[l.length-1].c;
  let alt = Math.min(...l.map(k=>k.l)), ust = Math.max(...l.map(k=>k.h));
  const pay = (ust-alt || fiyat*1e-4)*.06; alt -= pay; ust += pay;
  const y = v => UST+(ust-v)/(ust-alt)*(taban-UST), x = i => (i+sayi-l.length)*bw+bw/2, fy = y(fiyat);
  const ham = (ust-alt)/6, us = 10**Math.floor(Math.log10(ham)), adim = [1,2,2.5,5,10].map(k=>k*us).find(k=>k>=ham*.999),
    hane = (String(+adim.toPrecision(2)).split(".")[1]||"").length;
  let o = "";
  for(let v=Math.ceil(alt/adim)*adim; v<ust; v+=adim){
    const Y = y(v);
    o += `<path d="M0 ${Y}H${W-SAG}" stroke="#23262c"/>`;
    if(Y<fy-20 || Y>fy+42) o += `<text x="${W}" y="${Y+4}" text-anchor="end">${fmt(v,hane)}</text>`;
  }
  const saatAdim = [5,10,15,30,60,120,180,240,360].find(k=>k*bw/dilim>=70) || 720, hacim = Math.max(...l.map(k=>k.v)) || 1, en = Math.min(bw-3,14);
  l.forEach((k,i)=>{
    const yuk = k.c>=k.o, renk = yuk?"#22c985":"#ef6868", X = x(i), y1 = y(Math.max(k.o,k.c)), y2 = y(Math.min(k.o,k.c)), vh = k.v/hacim*HACIM;
    o += `<path d="M${X} ${y(k.h)}V${y(k.l)}" stroke="${renk}"/><rect x="${X-en/2}" y="${y1}" width="${en}" height="${Math.max(1.5,y2-y1)}" rx="1" fill="${yuk?"#191b20":renk}" stroke="${renk}"/>`
      + `<rect x="${X-en/2}" y="${H-EKSEN-vh}" width="${en}" height="${vh}" fill="#3a3e48"/>`;
    const yerel = k.t/60-new Date(k.t*1000).getTimezoneOffset();
    if(yerel%saatAdim===0 && X>18 && X<W-SAG-14) o += `<text x="${X}" y="${H-5}" text-anchor="middle">${saatYaz(k.t)}</text>`;
  });
  o += `<path d="M0 ${fy}H${W-SAG}" stroke="#92949e" stroke-dasharray="2 3"/>`
    + `<rect x="${W-SAG+3}" y="${fy-11}" width="${SAG-3}" height="22" rx="5" fill="#f4f4f5"/><text x="${W-4}" y="${fy+4.5}" text-anchor="end" style="fill:#101114;font-weight:600">${fmt(fiyat,fiyat>5000?0:2)}</text>`
    + `<text x="${W-4}" y="${fy+27}" text-anchor="end">${sureYaz(dilim*60-Math.floor(sn)%(dilim*60))}</text>`;
  let secili = l.length-1;
  if(parmak!==null && parmak<W-SAG){
    secili = Math.min(l.length-1, Math.max(0, Math.floor(parmak/bw)-(sayi-l.length)));
    o += `<path d="M${x(secili)} ${UST}V${H-EKSEN}" stroke="#b7a4ff" stroke-opacity=".6"/>`;
  }
  svg.innerHTML = o;
  const k = l[secili], olusan = secili===l.length-1;
  yaz("mumYazi", `${saatYaz(k.t)} açılış ${canliFmt(k.o)}, yüksek ${canliFmt(k.h)}, düşük ${canliFmt(k.l)}, ${olusan?"şu an":"kapanış"} ${canliFmt(k.c)}, hacim ${fmt(k.v,2)} ${coin}`);
  const son = l[l.length-1];
  yazHtml("mumFark", degisim(son.c/son.o-1, "bu mum"));
}
function anlikCiz(m, eski){
  const hazir = toplandi(coin), bos = eski || !hazir;
  const d = canli[coin], diger = coin==="BTC"?"ETH":"BTC";
  const kardes = yas(diger)<ESKI ? goruntu(canli[diger]).slice(-30) : null;
  const sonuc = SURELER.map(h=>{ const oylar = oyla(m, h, kardes, taze(d.df,30), taze(d.fn,300), coin); return {h, oylar, ...karari(oylar)}; });
  document.querySelectorAll("#uc button").forEach((b,i)=>{
    const r = sonuc[i], k = b.querySelector("b");
    b.setAttribute("aria-pressed", r.h===anlikH);
    k.textContent = bos ? "–" : r.karar;
    k.className = bos ? "" : r.karar==="LONG" ? "up" : r.karar==="SHORT" ? "dn" : "";
    b.querySelector("span").textContent = bos ? "–" : `${isaretli(r.S,0)} / ${r.n} oy`;
  });
  const r = sonuc[SURELER.indexOf(anlikH)], tum = r.oylar.length, yer = v => 50+v/tum*50;
  const cubuk = $("ray"), S = bos ? 0 : r.S;
  cubuk.style.left = Math.min(50,yer(S))+"%"; cubuk.style.width = Math.abs(S)/tum*50+"%";
  cubuk.style.background = r.karar==="LONG" ? "var(--up)" : r.karar==="SHORT" ? "var(--dn)" : "";
  $("esikAlt").style.left = yer(-r.esik)+"%"; $("esikUst").style.left = yer(r.esik)+"%";
  yaz("anlikSayi", `${bos?"–":r.n} / ${tum} oylamacı`);
  yazHtml("anlikYazi", eski ? "Canlı veri gecikti, yeniden bağlanılıyor." : !hazir ? `${tum} oylamacının verisi toplanıyor.`
    : `Skor <b>${isaretli(r.S,0)}</b> / ${r.n} oy (${r.up} yukarı, ${r.dn} aşağı). Karar için en az ±${r.esik} gerekli.`);
  const kutu = $("anlikOylar"), anahtar = coin+anlikH, once = kutu.anahtar===anahtar && !bos ? kutu.oylar : null;
  kutu.innerHTML = r.oylar.map((x,i)=>{
    const cls = x.deger===null?"yok":x.deger>0?"p":x.deger<0?"n":"z", isa = x.deger===null?"yok":x.deger>0?"+1":x.deger<0?"−1":"0";
    return `<div class="ao">${kacis(x.ad.replace(/ \(.*\)$/,""))}<span>${kacis(x.kisa||x.ac)}</span><div class="cip ${cls}${once && once[i]!==x.deger?" degisti":""}">${isa}</div></div>`;
  }).join("");
  kutu.anahtar = anahtar; kutu.oylar = r.oylar.map(x=>x.deger);
  kutu.classList.toggle("soluk", bos);
}
function kirilimCanli(m, d){
  if(!d.son){ yaz("kirCanli",""); return; }
  const k = kirilim(m.map(x=>x.c)), sert = Math.abs(k.best)>=K, uygun = k.best<0 ? k.rsi<RSI_E : k.rsi>100-RSI_E;
  $("kirCanli").className = "cok-kucuk"+(sert && uygun?" amb":"");
  yaz("kirCanli", sert && uygun ? `Şu an: mum böyle kapanırsa bot kuralı sağlanır, 30 dk ${k.best<0?"LONG (YUKARI)":"SHORT (AŞAĞI)"}.`
    : `Şu an, mum kapanmadan: %${Math.round(Math.abs(k.best)/K*100)} · ${fmt(Math.abs(k.best),1)}σ ${k.best>0?"yukarı":"aşağı"} · RSI ${fmt(k.rsi,0)}`);
}
function bosalt(){   // yeni coinin verisi gelene kadar öncekinin rakamları ekranda kalmaz
  for(const id of ["fiyat","endeks","endeksFark","mumKaynak"]) yaz(id, "–");
  $("fiyat").classList.remove("soluk");
  yazHtml("mumFark", ""); yaz("mumYazi", "Mumlar yükleniyor…"); yaz("kirCanli", ""); yaz("anlikYazi", "Canlı veri bekleniyor."); yaz("anlikSayi", "11 oylamacı");
  $("anlikYazi").son = null; $("grafik").innerHTML = ""; $("anlikOylar").innerHTML = ""; $("ray").style.width = 0;
  document.querySelectorAll("#uc b, #uc span").forEach(e=>{ e.textContent = "–"; e.className = ""; });
}
function ciz(sn){
  durumCiz(sn); sayacCiz(sn);
  const d = canli[coin], e = taze(d.endeks,30);
  if(!d.m.length){ if(ekrandaki && ekrandaki!==coin) bosalt(); ekrandaki = coin; return; }
  ekrandaki = coin;
  const eski = yas(coin)>ESKI, saniye = Math.floor(sn)!==sonSaniye;
  if(!kirli && !saniye) return;
  const m = goruntu(d), fiyat = m[m.length-1].c;
  canliFiyat = true;
  yaz("fiyat", canliFmt(fiyat)); yaz("mumKaynak", d.kaynak);
  for(const id of ["fiyat","mumFark","grafik"]) $(id).classList.toggle("soluk", eski);
  yaz("endeks", e ? canliFmt(e.p) : "–"); yaz("endeksFark", e && !eski ? isaretli(e.p-fiyat, fiyat>5000?1:2) : "–");
  piyasaCiz(); grafikCiz(m, sn);
  if(saniye){ anlikCiz(m, eski); kirilimCanli(m, d); sonSaniye = Math.floor(sn); }
  kirli = false;
}

function menuCiz(){
  let secili = "canli";
  for(const id of ["anlik","tahmin","haber"]) if($(id).getBoundingClientRect().top<160) secili = id;
  if(innerHeight+scrollY>=document.documentElement.scrollHeight-4) secili = "haber";
  document.querySelectorAll("#menu a").forEach(a=>a.classList.toggle("secili", a.hash==="#"+secili));
}

// ---------- döngü ----------
function tik(){
  if(document.hidden) return;
  const sn = simdi();
  for(const c of COINLER){
    const d = canli[c];
    if(d.son && sn>=d.son.t+60){ kapat(d); kirli = true; }
    bakim(c, sn);
  }
  for(const ad in AKIS) if(AKIS[ad].ws && Date.now()-sonSes(AKIS[ad], AKIS[ad].calisti)>KOPMA) koptu(ad);
  yanVeri(coin);
  binanceyeDon();
  ciz(sn);
}
function uyan(){   // uykudan dönünce eski bağlantıya ve birikmiş mesajların saatine güvenilmez
  uyanis = Date.now();
  saatFarki = saatFarki.length ? [Math.max(...saatFarki)] : [];
  for(const ad in AKIS) if(AKIS[ad].gerek){ birak(ad); AKIS[ad].deneme = 0; baglan(ad); }
  for(const c of COINLER){ canli[c].istek = canli[c].onay = 0; yanSifirla(c); }
}
document.addEventListener("visibilitychange", ()=>{ if(document.hidden) for(const ad in AKIS) birak(ad, AKIS[ad].gerek); else uyan(); });
window.addEventListener("online", uyan);

document.querySelectorAll("#seg button").forEach(b=>b.addEventListener("click", ()=>{
  if(ekrandaki===coin) return;
  parmak = null; kirli = true; sonSaniye = 0; yanSifirla(coin);
}));
document.querySelectorAll(".btn").forEach(b=>b.addEventListener("click", ()=>{ anlikH = +b.dataset.h; sonSaniye = 0; }));
document.querySelectorAll("#uc button").forEach(b=>b.addEventListener("click", ()=>{ anlikH = +b.dataset.h; sonSaniye = 0; tik(); }));
document.querySelectorAll("#dilim button").forEach(b=>b.addEventListener("click", ()=>{
  dilim = +b.dataset.dk; parmak = null; kirli = true;
  document.querySelectorAll("#dilim button").forEach(x=>x.setAttribute("aria-pressed", x===b));
  tik();
}));
for(const olay of ["pointerdown","pointermove"]) $("grafik").addEventListener(olay, e=>{ parmak = e.clientX-$("grafik").getBoundingClientRect().left; kirli = true; });
$("grafik").addEventListener("pointerleave", ()=>{ parmak = null; kirli = true; });
window.addEventListener("resize", ()=>{ kirli = true; });
window.addEventListener("scroll", menuCiz, {passive:true});

baglan("MEXC");
ilkYukleme.finally(()=>setInterval(tik, 250));
