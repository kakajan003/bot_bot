# Veri dalı

`kayit.csv`: sitedeki 11 oylamacının her 5 dakikalık oyu (+1/0/-1, boş = veri yok), 10/30/60 dk skor ve kararı, bot kuralının (sert hareket tersi) değerleri ve 10/30/60 dk sonraki fiyat (f10/f30/f60). `kayit.py` (main dalı) yazar, `.github/workflows/kayit.yml` çalıştırır. 30 günden eski satırlar silinir. canli=0 satırlar geriye dönük doldurulmuştur; emir defteri ve fonlama oyları bu satırlarda boştur.
