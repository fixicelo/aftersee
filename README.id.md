# Aftersee — Memori Feed

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · **Bahasa Indonesia** · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee adalah ekstensi browser untuk situs media sosial dan web secara umum. Aftersee mengingat postingan yang Anda lewati dan halaman yang Anda simpan, lalu mengubahnya menjadi arsip pribadi yang dapat dicari di perangkat Anda.

Aftersee berfungsi di Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu, dan Douyin. Anda dapat menyimpan halaman lain sendiri dari bilah alat atau menu browser.

![Pustaka Aftersee yang menampilkan postingan tersimpan, filter, dan kalender](store/screenshots/01-library.png)

## Yang dapat Anda lakukan

* Simpan postingan dari feed yang Anda jelajahi tanpa perlu menyukai atau menandainya sebagai bookmark.
* Simpan profil penulis yang Anda kunjungi agar dapat ditemukan lagi di Orang.
* Simpan halaman apa pun dengan Simpan halaman ini.
* Cari di seluruh keterangan, nama, hashtag, dan halaman tersimpan.
* Filter menurut platform, penulis, tanggal, media, dan lainnya.
* Urutkan hasil menurut Terakhir dilihat, terbaru, terlama, penulis, atau kecocokan terbaik.
* Atur postingan dengan tag dan koleksi, serta simpan pencarian yang ingin Anda buka kembali.
* Putar ulang satu hari postingan secara berurutan.
* Ekspor arsip Anda atau buat cadangan terenkripsi yang dilindungi frasa sandi.
* Nonaktifkan tangkapan untuk platform tertentu atau jeda sepenuhnya.

## Privasi

Aftersee menyimpan arsip Anda di browser pada perangkat Anda. Tidak ada akun, tidak ada sinkronisasi cloud, tidak ada analitik, dan tidak ada iklan.

Tangkapan otomatis hanya berjalan pada feed yang Anda biarkan aktif. Menyimpan halaman hanya membaca tab tersebut saat Anda memintanya. Baca [kebijakan privasi](PRIVACY.md) untuk detail lengkapnya.

## Bahasa

Antarmuka Aftersee tersedia dalam 18 bahasa: English, 繁體中文, 简体中文, 日本語, 한국어, Español, Français, Deutsch, Português (Brasil), Italiano, Русский, العربية, हिन्दी, বাংলা, اردو, Bahasa Indonesia, Türkçe, dan Tiếng Việt. Antarmuka mengikuti bahasa browser Anda saat pertama kali diluncurkan, dan Anda dapat mengubahnya kapan saja di Pengaturan.

## Pengembangan

Memerlukan Node 20+ dan pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Gunakan `pnpm dev` untuk build pengembangan Chromium atau `pnpm dev:firefox` untuk Firefox.

## Lisensi

[MIT](LICENSE)
