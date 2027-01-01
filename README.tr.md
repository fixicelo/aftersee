# Aftersee — Akış Belleği

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · **Türkçe** · [Tiếng Việt](README.vi.md)

Aftersee, sosyal siteler ve genel web için bir tarayıcı eklentisidir. Kaydırıp geçtiğiniz gönderileri ve kaydettiğiniz sayfaları hatırlar; bunları cihazınızda aranabilir bir kişisel arşive dönüştürür.

Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu ve Douyin'de çalışır. Diğer herhangi bir sayfayı araç çubuğundan veya tarayıcı menüsünden kendiniz kaydedebilirsiniz.

![Kaydedilen gönderileri, filtreleri ve bir takvimi gösteren Aftersee kütüphanesi](store/screenshots/01-library.png)

## Neler yapabilirsiniz

* Beğenmenize veya yer imlerine eklemenize gerek kalmadan gezindiğiniz akışlardaki gönderileri saklayın.
* Ziyaret ettiğiniz yazar profillerini kaydedin; böylece onları Kişiler altında yeniden bulabilirsiniz.
* Bu sayfayı kaydet ile herhangi bir sayfayı kaydedin.
* Açıklamalar, adlar, hashtag'ler ve kaydedilen sayfalar genelinde arama yapın.
* Platforma, yazara, tarihe, medyaya ve daha fazlasına göre filtreleyin.
* Sonuçları Son görülenler, en yeni, en eski, yazar veya en iyi eşleşme ölçütüne göre sıralayın.
* Gönderileri etiketler ve koleksiyonlarla düzenleyin ve yeniden dönmek istediğiniz bir aramayı kaydedin.
* Bir günün gönderilerini sırayla tekrar oynatın.
* Arşivinizi dışa aktarın veya bir parolayla korunan şifreli bir yedek oluşturun.
* Yakalamayı tek tek platformlar için kapatın veya tamamen duraklatın.

## Gizlilik

Aftersee arşivinizi cihazınızdaki tarayıcınızda tutar. Hesap yok, bulut eşitleme yok, analiz yok ve reklam yok.

Otomatik yakalama yalnızca açık bıraktığınız akışlarda çalışır. Bir sayfayı kaydetmek, o sekmeyi yalnızca siz istediğinizde okur. Tüm ayrıntılar için [gizlilik politikasını](PRIVACY.md) okuyun.

## Diller

Aftersee arayüzü 18 dilde kullanılabilir: İngilizce, Geleneksel Çince, Basitleştirilmiş Çince, Japonca, Korece, İspanyolca, Fransızca, Almanca, Portekizce (Brezilya), İtalyanca, Rusça, Arapça, Hintçe, Bengalce, Urduca, Endonezce, Türkçe ve Vietnamca. İlk açılışta tarayıcı dilinizi izler ve her zaman Ayarlar'dan değiştirilebilir.

## Geliştirme

Node 20+ ve pnpm gerektirir.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Bir Chromium geliştirme derlemesi için `pnpm dev`, Firefox için `pnpm dev:firefox` kullanın.

## Lisans

[MIT](LICENSE)
