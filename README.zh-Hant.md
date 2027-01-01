# Aftersee — 動態記憶

[English](README.md) · **繁體中文** · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee 是一個適用於社交網站和一般網頁的瀏覽器擴充功能。它會記住你滑過的帖文和儲存的頁面，把你瀏覽過的內容整理成裝置上可搜尋的個人存檔。

支援 Facebook、Instagram、Threads、X、小紅書、Reddit、Hacker News、Substack、Bluesky、YouTube、微博、知乎和抖音。其他網站也可以在工具列或瀏覽器選單使用「儲存此頁面」自行保存。

![Aftersee 收藏庫，顯示已保存的帖文、篩選器和日曆](store/screenshots/01-library.png)

## 你可以做什麼

* 保留瀏覽動態時看到的帖文，無須讚好或加入書籤。
* 記錄你到訪的作者頁，日後可在「人物」中找回。
* 使用「儲存此頁面」保存任何網頁。
* 搜尋內文、作者名稱、主題標籤和已儲存的頁面。
* 按平台、作者、日期、媒體等條件篩選。
* 按最近看過、最新、最舊、作者或最佳配對排序。
* 用標籤和收藏集整理帖文，並儲存想再次查看的搜尋。
* 按順序重播某一天的帖文。
* 匯出存檔，或以密碼短語建立加密備份。
* 個別停用平台的記錄功能，或完全暫停記錄。

## 私隱

Aftersee 會把存檔保留在你裝置上的瀏覽器內。不需要帳戶、不設雲端同步、沒有分析追蹤，也沒有廣告。

自動記錄只會在你仍然啟用的動態上執行。儲存頁面時，只會在你要求下讀取該分頁。完整內容請參閱[私隱政策](PRIVACY.md)。

## 語言

Aftersee 介面提供 18 種語言，包括繁體中文。首次啟動時會跟隨你的瀏覽器語言，之後可隨時在「設定」中更改。

## 開發

需要 Node 20 以上版本和 pnpm。

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

使用 `pnpm dev` 建立 Chromium 開發版本，或使用 `pnpm dev:firefox` 建立 Firefox 版本。

## 授權

[MIT](LICENSE)
