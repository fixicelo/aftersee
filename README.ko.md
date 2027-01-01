# Aftersee — 피드 메모리

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · **한국어** · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee는 소셜 사이트와 다양한 웹사이트에서 쓸 수 있는 브라우저 확장 프로그램입니다. 지나치는 게시물과 저장한 페이지를 기억해, 둘러본 내용을 내 기기에서 검색 가능한 개인 아카이브로 만들어 줍니다.

Facebook, Instagram, Threads, X, 샤오홍슈, Reddit, Hacker News, Substack, Bluesky, YouTube, 웨이보, 즈후, 더우인에서 작동합니다. 그 밖의 페이지는 툴바나 브라우저 메뉴에서 직접 저장할 수 있습니다.

![저장한 게시물, 필터, 캘린더가 표시된 Aftersee 라이브러리](store/screenshots/01-library.png)

## 할 수 있는 일

* 좋아요나 북마크를 누르지 않아도 둘러보는 피드의 게시물을 보관합니다.
* 방문한 작성자 프로필을 저장해 사람들에서 다시 찾을 수 있습니다.
* 이 페이지 저장으로 어떤 페이지든 저장합니다.
* 캡션, 이름, 해시태그, 저장한 페이지를 검색합니다.
* 플랫폼, 작성자, 날짜, 미디어 등으로 필터링합니다.
* 결과를 최근 본 순, 최신순, 오래된 순, 작성자순, 관련도순으로 정렬합니다.
* 태그와 컬렉션으로 게시물을 정리하고, 다시 보고 싶은 검색을 저장합니다.
* 하루 동안의 게시물을 순서대로 다시 봅니다.
* 아카이브를 내보내거나 암호로 보호되는 암호화된 백업을 만듭니다.
* 플랫폼별로 캡처를 끄거나 캡처를 완전히 일시 중지합니다.

## 개인정보

Aftersee는 아카이브를 내 기기의 브라우저 안에 보관합니다. 계정도 클라우드 동기화도 분석도 광고도 없습니다.

자동 캡처는 켜 둔 피드에서만 실행됩니다. 페이지를 저장할 때는 요청한 경우에만 해당 탭을 읽습니다. 자세한 내용은 [개인정보 처리방침](PRIVACY.md)을 참고하세요.

## 언어

Aftersee 인터페이스는 한국어를 포함한 18개 언어를 지원합니다. 처음 실행할 때는 브라우저 언어를 따르며, 설정에서 언제든 변경할 수 있습니다.

## 개발

Node 20 이상과 pnpm이 필요합니다.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Chromium 개발 빌드에는 `pnpm dev`를, Firefox에는 `pnpm dev:firefox`를 사용하세요.

## 라이선스

[MIT](LICENSE)
