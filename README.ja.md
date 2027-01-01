# Aftersee — フィードの記憶

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · **日本語** · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee は、SNS をはじめとするウェブサイトで使えるブラウザ拡張機能です。スクロールして通り過ぎた投稿や保存したページを覚え、閲覧した内容を端末上の検索可能な個人アーカイブにまとめます。

Facebook、Instagram、Threads、X、Xiaohongshu、Reddit、Hacker News、Substack、Bluesky、YouTube、Weibo、Zhihu、Douyin に対応しています。その他のページも、ツールバーまたはブラウザのメニューから自分で保存できます。

![保存した投稿、フィルター、カレンダーを表示した Aftersee ライブラリ](store/screenshots/01-library.png)

## できること

* いいねやブックマークをしなくても、閲覧したフィードの投稿を記録します。
* 訪れた投稿者プロフィールを保存して、「人物」から見つけ直せるようにします。
* 「このページを保存」でどのページでも保存できます。
* キャプション、名前、ハッシュタグ、保存したページを横断して検索できます。
* プラットフォーム、投稿者、日付、メディアなどで絞り込めます。
* 結果を「最近見た順」、新しい順、古い順、投稿者、ベストマッチで並べ替えられます。
* タグとコレクションで投稿を整理し、見返したい検索を保存できます。
* ある1日の投稿を順番にリプレイできます。
* アーカイブを書き出したり、パスフレーズで保護した暗号化バックアップを作成したりできます。
* プラットフォームごとにキャプチャをオフにしたり、全体を一時停止したりできます。

## プライバシー

Aftersee はアーカイブをお使いのブラウザ内、この端末上に保持します。アカウントもクラウド同期も分析も広告もありません。

自動キャプチャは、オンのままにしているフィードでのみ実行されます。ページの保存は、あなたが指示したときにそのタブだけを読み取ります。詳細は[プライバシーポリシー](PRIVACY.md)をご覧ください。

## 言語

Aftersee のインターフェースは、日本語を含む 18 言語に対応しています。初回起動時はブラウザの言語に従い、設定からいつでも変更できます。

## 開発

Node 20 以上と pnpm が必要です。

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Chromium 向けの開発ビルドには `pnpm dev`、Firefox 向けには `pnpm dev:firefox` を使用します。

## ライセンス

[MIT](LICENSE)
