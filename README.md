# Aftersee — Feed Memory

**English** · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee is a browser extension for social sites and the wider web. It remembers posts you scroll past and pages you save, turning them into a searchable personal archive on your device.

It works on Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu and Douyin. You can save any other page yourself from the toolbar or browser menu.

![The Aftersee library showing saved posts, filters and a calendar](store/screenshots/01-library.png)

## What you can do

* Keep posts from the feeds you browse without needing to like or bookmark them.
* Save author profiles you visit so you can find them again under People.
* Save any page with Save this page.
* Search across captions, names, hashtags and saved pages.
* Filter by platform, author, date, media and more.
* Sort results by Recently seen, newest, oldest, author or best match.
* Organise posts with tags and collections, and save a search you want to revisit.
* Replay a day of posts in order.
* Export your archive or create an encrypted backup protected by a passphrase.
* Turn capture off for individual platforms or pause it completely.

## Privacy

Aftersee keeps your archive in your browser on your device. There is no account, no cloud sync, no analytics and no advertising.

Automatic capture only runs on feeds you have left enabled. Saving a page reads that tab only when you ask. Read the [privacy policy](PRIVACY.md) for the full details.

## Languages

The Aftersee interface is available in 18 languages, including English. It follows your browser language on first launch, and you can change it at any time in Settings.

## Development

Requires Node 20+ and pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Use `pnpm dev` for a Chromium development build or `pnpm dev:firefox` for Firefox.

## License

[MIT](LICENSE)
