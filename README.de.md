# Aftersee — Feed-Gedächtnis

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · **Deutsch** · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee ist eine Browsererweiterung für soziale Netzwerke und das allgemeine Web. Sie merkt sich Beiträge, an denen Sie vorbeiscrollen, und Seiten, die Sie speichern, und macht daraus ein durchsuchbares persönliches Archiv auf Ihrem Gerät.

Sie funktioniert auf Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu und Douyin. Jede andere Seite lässt sich über die Symbolleiste oder das Browsermenü selbst speichern.

![Die Aftersee-Bibliothek mit gespeicherten Beiträgen, Filtern und einem Kalender](store/screenshots/01-library.png)

## Was man tun kann

* Beiträge aus den durchsuchten Feeds aufbewahren, ohne sie liken oder als Lesezeichen speichern zu müssen.
* Besuchte Autorenprofile speichern, um sie unter Personen wiederzufinden.
* Jede Seite mit „Diese Seite speichern“ ablegen.
* Bildunterschriften, Namen, Hashtags und gespeicherte Seiten durchsuchen.
* Nach Plattform, Autor, Datum, Medien und mehr filtern.
* Ergebnisse nach Zuletzt gesehen, Neueste, Älteste, Autor oder Beste Übereinstimmung sortieren.
* Beiträge mit Tags und Sammlungen organisieren und eine Suche speichern, die man später wieder aufrufen möchte.
* Einen Tag voller Beiträge der Reihe nach wiedergeben.
* Das Archiv exportieren oder eine verschlüsselte, mit einer Passphrase geschützte Sicherung erstellen.
* Die Erfassung für einzelne Plattformen ausschalten oder vollständig pausieren.

## Datenschutz

Aftersee bewahrt Ihr Archiv im Browser auf Ihrem Gerät auf. Es gibt kein Konto, keine Cloud-Synchronisierung, keine Analyse und keine Werbung.

Die automatische Erfassung läuft nur auf Feeds, die aktiviert gelassen wurden. Beim Speichern einer Seite wird der entsprechende Tab nur auf Anfrage gelesen. Die vollständigen Angaben stehen in der [Datenschutzerklärung](PRIVACY.md).

## Sprachen

Die Aftersee-Oberfläche ist in 18 Sprachen verfügbar, darunter Deutsch. Beim ersten Start folgt sie der Browsersprache und lässt sich jederzeit in den Einstellungen ändern.

## Entwicklung

Erfordert Node 20+ und pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

`pnpm dev` für eine Chromium-Entwicklungsversion oder `pnpm dev:firefox` für Firefox verwenden.

## Lizenz

[MIT](LICENSE)
