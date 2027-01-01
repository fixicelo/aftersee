# Aftersee — Memoria del feed

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · **Italiano** · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee è un'estensione del browser per i social network e il web in generale. Ricorda i post che scorri e le pagine che salvi, trasformandoli in un archivio personale ricercabile sul tuo dispositivo.

Funziona su Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu e Douyin. Puoi salvare tu stesso qualsiasi altra pagina dalla barra degli strumenti o dal menu del browser.

![La biblioteca di Aftersee con post salvati, filtri e un calendario](store/screenshots/01-library.png)

## Cosa puoi fare

* Conserva i post dei feed che navighi senza dover mettere like o aggiungerli ai segnalibri.
* Salva i profili degli autori che visiti per ritrovarli in Persone.
* Salva qualsiasi pagina con Salva questa pagina.
* Cerca in didascalie, nomi, hashtag e pagine salvate.
* Filtra per piattaforma, autore, data, contenuti multimediali e altro.
* Ordina i risultati per Visti di recente, più recenti, più vecchi, autore o migliore corrispondenza.
* Organizza i post con etichette e raccolte e salva le ricerche da riprendere in seguito.
* Rivedi i post di una giornata in ordine.
* Esporta il tuo archivio o crea un backup cifrato protetto da una passphrase.
* Disattiva l'acquisizione per singole piattaforme o mettila in pausa completamente.

## Privacy

Aftersee conserva il tuo archivio nel browser, sul tuo dispositivo. Non ci sono account, sincronizzazione cloud, analisi dei dati né pubblicità.

L'acquisizione automatica funziona solo sui feed che hai lasciato attivi. Il salvataggio di una pagina legge quella scheda solo quando lo chiedi. Consulta l'[informativa sulla privacy](PRIVACY.md) per tutti i dettagli.

## Lingue

L'interfaccia di Aftersee è disponibile in 18 lingue, tra cui l'italiano. Al primo avvio segue la lingua del browser e puoi cambiarla in qualsiasi momento in Impostazioni.

## Sviluppo

Richiede Node 20+ e pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Usa `pnpm dev` per una build di sviluppo per Chromium o `pnpm dev:firefox` per Firefox.

## Licenza

[MIT](LICENSE)
