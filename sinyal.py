import json, math, os, time, urllib.request

BOT_TOKEN = os.environ["BOT_TOKEN"]
CHAT_ID = os.environ["CHAT_ID"]
COINS = {"BTC": "BTC-USD", "ETH": "ETH-USD"}
K, RSI_E, SOGU, SAAT = 2.5, 15.0, 30, 48
BILGI_MESAJI = True
STATE = "state.json"


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "sinyal-bot"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read())


def mumlar(urun, adet):
    son = int(time.time()) // 60 * 60
    out = {}
    bitis = son
    while len(out) < adet:
        bas = bitis - 300 * 60
        u = (f"https://api.exchange.coinbase.com/products/{urun}/candles"
             f"?granularity=60&start={bas}&end={bitis - 60}")
        for t, lo, hi, op, cl, v in get(u):
            if t < son:
                out[t] = cl
        bitis = bas
        time.sleep(0.3)
    return sorted(out.items())[-adet:]


def telegram(metin):
    data = json.dumps({"chat_id": CHAT_ID, "text": metin}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{BOT_TOKEN}/sendMessage",
                                 data=data, headers={"Content-Type": "application/json"})
    urllib.request.urlopen(req, timeout=20).read()


def hesapla(px, i, N):
    r5 = lambda j: (px[j] - px[j - 5]) / px[j - 5] * 100
    s5 = math.sqrt(sum(r5(j) ** 2 for j in range(i - N + 1, i + 1)) / N)
    z15 = (px[i] - px[i - 15]) / px[i - 15] * 100 / (s5 * math.sqrt(3))
    z30 = (px[i] - px[i - 30]) / px[i - 30] * 100 / (s5 * math.sqrt(6))
    best = z30 if abs(z30) > abs(z15) else z15
    g = sum(max(r5(i - 5 * k), 0) for k in range(14))
    l = sum(max(-r5(i - 5 * k), 0) for k in range(14))
    rsi = 100.0 if l == 0 else 100 - 100 / (1 + g / l)
    return best, rsi


def main():
    ilk = not os.path.exists(STATE)
    st = {} if ilk else json.load(open(STATE))
    if ilk:
        telegram("Sinyal botu calisiyor. BTC ve ETH 5 dakikada bir kontrol ediliyor.")
    N = SAAT * 60
    simdi = int(time.time())
    for coin, urun in COINS.items():
        c = st.setdefault(coin, {"son": 0, "kapali": 0, "bekleyen": [], "dogru": 0, "yanlis": 0, "sert": False})
        data = mumlar(urun, N + 40)
        ts = [t for t, _ in data]
        px = [p for _, p in data]
        fiyat_at = dict(data)
        kalan = []
        for b in c["bekleyen"]:
            cikis_t = b["t"] + 30 * 60
            if cikis_t in fiyat_at:
                fark = (fiyat_at[cikis_t] - b["fiyat"]) * b["yon"]
                ok = fark > 0
                c["dogru" if ok else "yanlis"] += 1
                n = c["dogru"] + c["yanlis"]
                telegram(f"{coin} sonuc: {'DOGRU' if ok else 'YANLIS'} ({'LONG' if b['yon'] == 1 else 'SHORT'} "
                         f"{b['fiyat']:.1f} -> {fiyat_at[cikis_t]:.1f}). Toplam {c['dogru']}/{n} (%{100 * c['dogru'] / n:.0f})")
            else:
                kalan.append(b)
        c["bekleyen"] = kalan
        for i in range(N + 35, len(px)):
            t = ts[i]
            if t <= c["son"]:
                continue
            c["son"] = t
            if simdi - t > 20 * 60:
                continue
            best, rsi = hesapla(px, i, N)
            sert = abs(best) >= K
            if sert and t > c["kapali"]:
                rsi_ok = (best < 0 and rsi < RSI_E) or (best > 0 and rsi > 100 - RSI_E)
                saat = time.strftime("%H:%M", time.gmtime(t + 60 + 5 * 3600))
                if rsi_ok:
                    yon = 1 if best < 0 else -1
                    telegram(f"GIR {coin}: 30 dk {'LONG (YUKARI)' if yon == 1 else 'SHORT (ASAGI)'}\n"
                             f"Fiyat {px[i]:.1f} | hareket {best:.1f} sigma | RSI {rsi:.0f} | {saat}")
                    c["bekleyen"].append({"t": t, "fiyat": px[i], "yon": yon})
                    c["kapali"] = t + SOGU * 60
                elif BILGI_MESAJI and not c["sert"]:
                    telegram(f"Bilgi {coin}: sert hareket ({best:.1f} sigma) ama RSI {rsi:.0f}, sinyal yok. {saat}")
            c["sert"] = sert
    json.dump(st, open(STATE, "w"))


if __name__ == "__main__":
    main()
