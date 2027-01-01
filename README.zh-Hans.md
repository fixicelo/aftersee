# Aftersee — 动态记忆

[English](README.md) · [繁體中文](README.zh-Hant.md) · **简体中文** · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee 是一个适用于社交网站和一般网页的浏览器扩展。它会记住你刷过的帖子和保存的页面，把你浏览过的内容整理成设备上可搜索的个人存档。

支持 Facebook、Instagram、Threads、X、小红书、Reddit、Hacker News、Substack、Bluesky、YouTube、微博、知乎和抖音。其他网站也可以在工具栏或浏览器菜单中使用“保存此页面”自行保存。

![Aftersee 收藏库，显示已保存的帖子、筛选器和日历](store/screenshots/01-library.png)

## 你可以做什么

* 保留浏览动态时看到的帖子，无须点赞或添加书签。
* 记录你访问过的作者页面，日后可在“人物”中找回。
* 使用“保存此页面”保存任何网页。
* 搜索正文、作者名称、话题标签和已保存的页面。
* 按平台、作者、日期、媒体等条件筛选。
* 按最近看过、最新、最旧、作者或最佳匹配排序。
* 用标签和收藏集整理帖子，并保存想再次查看的搜索。
* 按顺序重播某一天的帖子。
* 导出存档，或用密码短语创建加密备份。
* 单独关闭某个平台的记录功能，或完全暂停记录。

## 隐私

Aftersee 会把存档保留在你设备上的浏览器内。不需要账户、没有云端同步、没有分析追踪，也没有广告。

自动记录只会在你仍然启用的动态上运行。保存页面时，只会在你要求下读取该标签页。完整内容请参阅[隐私政策](PRIVACY.md)。

## 语言

Aftersee 界面提供 18 种语言，包括简体中文。首次启动时会跟随你的浏览器语言，之后可随时在“设置”中更改。

## 开发

需要 Node 20 或更高版本和 pnpm。

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

使用 `pnpm dev` 创建 Chromium 开发版本，或使用 `pnpm dev:firefox` 创建 Firefox 版本。

## 许可

[MIT](LICENSE)
