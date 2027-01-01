# Aftersee — Bộ nhớ bảng tin

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · **Tiếng Việt**

Aftersee là tiện ích trình duyệt dành cho các trang mạng xã hội và web nói chung. Nó ghi nhớ những bài đăng bạn lướt qua và những trang bạn lưu, biến chúng thành kho lưu trữ cá nhân có thể tìm kiếm được trên thiết bị của bạn.

Nó hoạt động trên Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu và Douyin. Bạn có thể tự lưu bất kỳ trang nào khác từ thanh công cụ hoặc menu của trình duyệt.

![Thư viện Aftersee hiển thị các bài đăng đã lưu, bộ lọc và lịch](store/screenshots/01-library.png)

## Những gì bạn có thể làm

* Giữ các bài đăng từ những bảng tin bạn duyệt mà không cần thả tim hay đánh dấu.
* Lưu hồ sơ tác giả bạn ghé thăm để có thể tìm lại dưới mục Mọi người.
* Lưu bất kỳ trang nào bằng Lưu trang này.
* Tìm kiếm trong chú thích, tên, thẻ hashtag và các trang đã lưu.
* Lọc theo nền tảng, tác giả, ngày, phương tiện và nhiều thứ khác.
* Sắp xếp kết quả theo Mới xem gần đây, mới nhất, cũ nhất, tác giả hoặc phù hợp nhất.
* Tổ chức bài đăng bằng thẻ và bộ sưu tập, đồng thời lưu một tìm kiếm bạn muốn xem lại.
* Phát lại các bài đăng trong một ngày theo đúng thứ tự.
* Xuất kho lưu trữ của bạn hoặc tạo bản sao lưu mã hóa được bảo vệ bằng cụm mật khẩu.
* Tắt thu thập cho từng nền tảng hoặc tạm dừng hoàn toàn.

## Quyền riêng tư

Aftersee giữ kho lưu trữ của bạn trong trình duyệt trên chính thiết bị của bạn. Không có tài khoản, không đồng bộ đám mây, không phân tích và không quảng cáo.

Thu thập tự động chỉ chạy trên những bảng tin bạn đã để bật. Việc lưu một trang chỉ đọc thẻ đó khi bạn yêu cầu. Đọc [chính sách quyền riêng tư](PRIVACY.md) để xem đầy đủ chi tiết.

## Ngôn ngữ

Giao diện Aftersee có sẵn bằng 18 ngôn ngữ, bao gồm tiếng Việt. Nó theo ngôn ngữ trình duyệt của bạn trong lần khởi chạy đầu tiên và bạn có thể thay đổi bất cứ lúc nào trong Cài đặt.

## Phát triển

Yêu cầu Node 20+ và pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Dùng `pnpm dev` để tạo bản dựng phát triển cho Chromium hoặc `pnpm dev:firefox` cho Firefox.

## Giấy phép

[MIT](LICENSE)
