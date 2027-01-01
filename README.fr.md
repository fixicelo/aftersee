# Aftersee — Mémoire du fil

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · **Français** · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee est une extension de navigateur pour les réseaux sociaux et le web en général. Elle se souvient des publications que vous faites défiler et des pages que vous enregistrez, et les transforme en une archive personnelle consultable sur votre appareil.

Elle fonctionne sur Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu et Douyin. Vous pouvez enregistrer vous-même toute autre page depuis la barre d'outils ou le menu du navigateur.

![La bibliothèque Aftersee affichant des publications enregistrées, des filtres et un calendrier](store/screenshots/01-library.png)

## Ce que vous pouvez faire

* Conservez les publications des fils que vous parcourez sans avoir à les liker ni à les mettre en favori.
* Enregistrez les profils d'auteurs que vous visitez pour les retrouver ensuite dans Personnes.
* Enregistrez n'importe quelle page avec Enregistrer cette page.
* Recherchez parmi les légendes, les noms, les hashtags et les pages enregistrées.
* Filtrez par plateforme, auteur, date, médias et plus encore.
* Triez les résultats par Vues récemment, plus récentes, plus anciennes, auteur ou meilleure correspondance.
* Organisez les publications avec des étiquettes et des collections, et enregistrez une recherche que vous souhaitez retrouver.
* Rejouez une journée de publications dans l'ordre.
* Exportez votre archive ou créez une sauvegarde chiffrée protégée par une phrase secrète.
* Désactivez la capture pour certaines plateformes ou mettez-la entièrement en pause.

## Confidentialité

Aftersee conserve votre archive dans votre navigateur, sur votre appareil. Il n'y a ni compte, ni synchronisation dans le cloud, ni analyse, ni publicité.

La capture automatique ne s'exécute que sur les fils que vous avez laissés activés. L'enregistrement d'une page ne lit cet onglet que lorsque vous le demandez. Consultez la [politique de confidentialité](PRIVACY.md) pour tous les détails.

## Langues

L'interface d'Aftersee est disponible en 18 langues, dont le français. Elle suit la langue de votre navigateur au premier lancement et vous pouvez la changer à tout moment dans les Paramètres.

## Développement

Requiert Node 20+ et pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Utilisez `pnpm dev` pour une version de développement Chromium ou `pnpm dev:firefox` pour Firefox.

## Licence

[MIT](LICENSE)
