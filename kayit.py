# Oylamacı kaydı: sitedeki (index.html) 11 oylamacının her 5 dakikalık oyunu,
# skor/kararı ve 10/30/60 dk sonraki fiyatı kayit.csv'ye yazar.
# Telegram'a hiçbir şey göndermez. Kullanım: python kayit.py yol/kayit.csv
import csv, json, math, os, sys, time, urllib.request

COINS = ("BTC", "ETH")
SEMBOL = {"BTC": {"binance": "BTCUSDT", "coinbase": "BTC-USD", "okx": "BTC-USDT-SWAP", "kraken": "XBTUSD"},
          "ETH": {"binance": "ETHUSDT", "coinbase": "ETH-USD", "okx": "ETH-USDT-SWAP", "kraken": "ETHUSD"}}
BINANCE = ("https://data-api.binance.vision", "https://api.binance.com")
PENCERE = 48 * 60 + 40        # sitedeki gibi her hesap için son 2920 dk mum
GERI = 24 * 60                # kaçırılan 5 dk anlarını en çok 24 saat geriye doldur
SAKLA = 30 * 86400            # 30 günden eski satırları sil
UFUK = (10, 30, 60)
K, RSI_E = 2.5, 15.0          # sinyal.py kuralı

OYLAR = ["mom10", "mom30", "mom60", "kisa", "trend", "ust_trend", "rsi5", "rsi15", "vwap", "baski",
         "alici10", "alici30", "alici60", "defter", "fonlama", "kardes"]
SUTUN = (["zaman_utc", "zaman_yerel", "t", "coin", "kaynak", "canli", "fiyat"] + OYLAR
         + [f"{a}{h}" for h in UFUK for a in ("skor", "n", "karar")]
         + ["kir_sigma", "kir_rsi", "bot", "oynaklik", "rsi5_d", "rsi15_d", "defter_pay", "fonlama_oran"]
         + [f"f{h}" for h in UFUK])


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "sinyal-kayit"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


# ---------- 1 dk mumlar: {t: (o, h, l, c, v, tb)} ----------
def mum_binance(c, adet):
    for host in BINANCE:
        try:
            out, bitis = {}, None
            while len(out) < adet:
                u = f"{host}/api/v3/klines?symbol={SEMBOL[c]['binance']}&interval=1m&limit=1000"
                d = get(u + (f"&endTime={bitis}" if bitis else ""))
                if not d:
                    break
                for k in d:
                    out[k[0] // 1000] = (float(k[1]), float(k[2]), float(k[3]), float(k[4]), float(k[5]), float(k[9]))
                bitis = d[0][0] - 1
                if len(d) < 1000:
                    break
            if len(out) > 300:
                return out
        except Exception:
            pass
    raise RuntimeError("Binance yok")


def mum_coinbase(c, adet):
    out, bitis = {}, int(time.time()) // 60 * 60
    for _ in range(math.ceil(adet / 300)):
        bas = bitis - 300 * 60
        d = get(f"https://api.exchange.coinbase.com/products/{SEMBOL[c]['coinbase']}/candles"
                f"?granularity=60&start={bas}&end={bitis - 60}")
        for t, lo, hi, op, cl, v in d:
            out[t] = (op, hi, lo, cl, v, None)
        bitis = bas
        time.sleep(0.3)
    return out


def mumlar(c, adet):
    simdi = int(time.time()) // 60 * 60
    for ad, f in (("Binance", mum_binance), ("Coinbase", mum_coinbase)):
        try:
            m = {t: x for t, x in f(c, adet).items() if t < simdi and math.isfinite(x[3])}
            if len(m) > 300:
                return ad, m
        except Exception:
            pass
    raise RuntimeError("mum yok")


def defter(c):
    s = SEMBOL[c]
    sira = [lambda: (lambda d: (d["bids"], d["asks"]))(get(f"{BINANCE[0]}/api/v3/depth?symbol={s['binance']}&limit=20")),
            lambda: (lambda d: (d["data"][0]["bids"], d["data"][0]["asks"]))(get(f"https://www.okx.com/api/v5/market/books?instId={s['okx']}&sz=20")),
            lambda: (lambda d: (d["bids"], d["asks"]))(get(f"https://api.exchange.coinbase.com/products/{s['coinbase']}/book?level=2")),
            lambda: (lambda d: list(d["result"].values())[0])(get(f"https://api.kraken.com/0/public/Depth?pair={s['kraken']}&count=20"))]
    for f in sira:
        try:
            r = f()
            b, a = (r["bids"], r["asks"]) if isinstance(r, dict) else r
            sb, sa = sum(float(x[1]) for x in b[:20]), sum(float(x[1]) for x in a[:20])
            if sb + sa > 0:
                return sb / (sb + sa)
        except Exception:
            pass
    return None


def fonlama(c):
    s = SEMBOL[c]
    sira = [lambda: float(get(f"https://www.okx.com/api/v5/public/funding-rate?instId={s['okx']}")["data"][0]["fundingRate"]),
            lambda: float(get(f"https://fapi.binance.com/fapi/v1/premiumIndex?symbol={s['binance']}")["lastFundingRate"]),
            lambda: float(get(f"https://api.bybit.com/v5/market/tickers?category=linear&symbol={s['binance']}")["result"]["list"][0]["fundingRate"])]
    for f in sira:
        try:
            r = f()
            if math.isfinite(r):
                return r
        except Exception:
            pass
    return None


# ---------- index.html ile aynı hesaplar ----------
def ema(d, n):
    k, e = 2 / (n + 1), d[0]
    for x in d[1:]:
        e = x * k + e * (1 - k)
    return e


def topla(m, dk):  # m: [(t,o,h,l,c,v,tb)] -> tamamlanmış dk'lık barlar [(t,o,h,l,c)]
    out, cur, son = [], None, m[-1][0] + 60
    for t, o, h, l, c, v, tb in m:
        b = t // (dk * 60) * dk * 60
        if cur is None or cur[0] != b:
            if cur:
                out.append(cur)
            cur = [b, o, h, l, c]
        else:
            cur[2], cur[3], cur[4] = max(cur[2], h), min(cur[3], l), c
    if cur and cur[0] + dk * 60 <= son:
        out.append(cur)
    return out


def rsi_wilder(k, n=14):
    if len(k) < n + 1:
        return None
    g = sum(max(k[i] - k[i - 1], 0) for i in range(1, n + 1)) / n
    l = sum(max(k[i - 1] - k[i], 0) for i in range(1, n + 1)) / n
    for i in range(n + 1, len(k)):
        d = k[i] - k[i - 1]
        g, l = (g * (n - 1) + max(d, 0)) / n, (l * (n - 1) + max(-d, 0)) / n
    return 100.0 if l == 0 else 100 - 100 / (1 + g / l)


def isaret(x, ust, alt):
    return 1 if x > ust else -1 if x < alt else 0


def oyla(m, kardes, df, fn):
    px = [x[4] for x in m]
    n, son = len(px), px[-1]
    lr = [math.log(px[j] / px[j - 1]) for j in range(max(1, n - 1440), n)]
    s1 = math.sqrt(sum(r * r for r in lr) / len(lr))
    o = {"oynaklik": s1}
    for h in UFUK:
        ret, olu = son / px[n - 1 - h] - 1, 0.25 * s1 * math.sqrt(h)
        o[f"mom{h}"] = isaret(ret, olu, -olu)
        tv = sum(x[5] for x in m[-h:])
        o[f"alici{h}"] = (isaret(sum(x[6] for x in m[-h:]) / tv if tv > 0 else .5, .55, .45)
                          if all(x[6] is not None for x in m[-h:]) else None)
    r5, r15 = son / px[n - 6] - 1, son / px[n - 16] - 1
    o["kisa"] = 1 if r5 > 0 and r15 > 0 else -1 if r5 < 0 and r15 < 0 else 0
    b15 = topla(m, 15)
    o["trend"] = isaret(son, e21 := ema([b[4] for b in b15[-80:]], 21), e21)
    b60 = [b[4] for b in topla(m, 60)]
    o["ust_trend"] = (lambda a, b: isaret(a, b, b))(ema(b60, 9), ema(b60, 21)) if len(b60) >= 22 else None
    for bd in (5, 15):
        rs = rsi_wilder([b[4] for b in topla(m, bd)[-120:]])
        o[f"rsi{bd}_d"] = rs
        o[f"rsi{bd}"] = None if rs is None else 1 if rs < 30 else -1 if rs > 70 else 0
    pv = vv = 0.0
    for t, op, hi, lo, cl, v, tb in m[-1440:]:
        pv, vv = pv + (hi + lo + cl) / 3 * v, vv + v
    o["vwap"] = isaret(son, pv / vv, pv / vv) if vv > 0 else None
    lb = b15[-1] if b15 else None
    o["baski"] = (isaret(((lb[4] - lb[3]) - (lb[2] - lb[4])) / (lb[2] - lb[3]), .1, -.1)
                  if lb and lb[2] > lb[3] else None)
    o["defter_pay"], o["fonlama_oran"] = df, fn
    o["defter"] = None if df is None else isaret(df, .55, .45)
    o["fonlama"] = None if fn is None else -1 if fn > 0.0002 else 1 if fn < -0.00005 else 0
    o["kardes"] = isaret(kardes[-1] / kardes[-16] - 1, 0, 0) if kardes and len(kardes) >= 16 else None
    for h in UFUK:
        ad = [f"mom{h}", "kisa", "trend", "ust_trend", "rsi15" if h >= 60 else "rsi5", "vwap", "baski",
              f"alici{h}", "defter", "fonlama", "kardes"]
        g = [o[a] for a in ad if o[a] is not None]
        S, esik = sum(g), 3 if len(g) >= 8 else 2
        o[f"skor{h}"], o[f"n{h}"] = S, len(g)
        o[f"karar{h}"] = "LONG" if S >= esik else "SHORT" if S <= -esik else "BELIRSIZ"
    return o


def kirilim(px):  # sinyal.py hesapla() ile aynı
    i = len(px) - 1
    N = min(48 * 60, i - 4)
    r5 = lambda j: (px[j] - px[j - 5]) / px[j - 5] * 100
    s5 = math.sqrt(sum(r5(j) ** 2 for j in range(i - N + 1, i + 1)) / N)
    z15 = (px[i] - px[i - 15]) / px[i - 15] * 100 / (s5 * math.sqrt(3))
    z30 = (px[i] - px[i - 30]) / px[i - 30] * 100 / (s5 * math.sqrt(6))
    best = z30 if abs(z30) > abs(z15) else z15
    g = sum(max(r5(i - 5 * k), 0) for k in range(14))
    l = sum(max(-r5(i - 5 * k), 0) for k in range(14))
    rsi = 100.0 if l == 0 else 100 - 100 / (1 + g / l)
    bot = ""
    if abs(best) >= K and ((best < 0 and rsi < RSI_E) or (best > 0 and rsi > 100 - RSI_E)):
        bot = "LONG" if best < 0 else "SHORT"
    return best, rsi, bot


def yaz_sayi(x, d):
    return "" if x is None else str(x) if isinstance(x, int) else f"{x:.{d}f}"


def main(yol):
    satirlar = []
    if os.path.exists(yol):
        with open(yol, newline="") as f:
            satirlar = list(csv.DictReader(f))
    simdi = int(time.time())
    veri = {c: mumlar(c, PENCERE + GERI + 70) for c in COINS}
    for c in COINS:
        ad, mm = veri[c]
        km = veri["ETH" if c == "BTC" else "BTC"][1]
        ts = sorted(mm)
        m = [(t,) + mm[t] for t in ts]
        indeks = {t: i for i, t in enumerate(ts)}
        benim = [r for r in satirlar if r["coin"] == c]
        son_t = max((int(r["t"]) for r in benim), default=0)
        # 1) eski satırların 10/30/60 dk sonucunu doldur (aynı kaynaktan)
        for r in benim:
            for h in UFUK:
                hedef = int(r["t"]) + h * 60 - 60
                if not r[f"f{h}"] and r["kaynak"] == ad and hedef in mm:
                    r[f"f{h}"] = f"{mm[hedef][3]:.2f}"
        # 2) kaçırılan 5 dk anları + şimdiki an için yeni satırlar
        sonuncu = (ts[-1] + 60) // 300 * 300
        an = max(son_t + 300, sonuncu - GERI * 60)
        while an <= sonuncu:
            i = indeks.get(an - 60)
            if i is not None and i + 1 >= PENCERE:
                pencere = m[i + 1 - PENCERE:i + 1]
                canli = simdi - an < 300
                kardes = [km[t][3] for t in sorted(km) if t < an][-30:]
                o = oyla(pencere, kardes, defter(c) if canli else None, fonlama(c) if canli else None)
                best, rsi, bot = kirilim([x[4] for x in pencere])
                r = {k: "" for k in SUTUN}
                r.update({k: yaz_sayi(o.get(k), 0) for k in OYLAR})
                for h in UFUK:
                    r[f"skor{h}"], r[f"n{h}"], r[f"karar{h}"] = str(o[f"skor{h}"]), str(o[f"n{h}"]), o[f"karar{h}"]
                    hedef = an + h * 60 - 60
                    if hedef in mm:
                        r[f"f{h}"] = f"{mm[hedef][3]:.2f}"
                r.update({"zaman_utc": time.strftime("%Y-%m-%d %H:%M", time.gmtime(an)),
                          "zaman_yerel": time.strftime("%Y-%m-%d %H:%M", time.gmtime(an + 5 * 3600)),
                          "t": str(an), "coin": c, "kaynak": ad, "canli": "1" if canli else "0",
                          "fiyat": f"{pencere[-1][4]:.2f}", "kir_sigma": f"{best:.2f}", "kir_rsi": f"{rsi:.1f}",
                          "bot": bot, "oynaklik": f"{o['oynaklik']:.6f}", "rsi5_d": yaz_sayi(o["rsi5_d"], 1),
                          "rsi15_d": yaz_sayi(o["rsi15_d"], 1), "defter_pay": yaz_sayi(o["defter_pay"], 3),
                          "fonlama_oran": yaz_sayi(o["fonlama_oran"], 6)})
                satirlar.append(r)
            an += 300
    satirlar = [r for r in satirlar if int(r["t"]) > simdi - SAKLA]
    satirlar.sort(key=lambda r: (int(r["t"]), r["coin"]))
    with open(yol, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=SUTUN, extrasaction="ignore")
        w.writeheader()
        w.writerows(satirlar)
    print(len(satirlar), "satır")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "kayit.csv")
