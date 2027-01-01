import { normalizeWhitespace } from "../text";

/**
 * Facebook and Instagram write automatic alt text for photos when the author
 * provides none: "Photo by … on …", "May be an image of …", "Text that says
 * …", "可能是文字的圖像". That is a screen-reader description of the picture,
 * not the author's caption, so it must never become post.text.
 *
 * The dictionary below is keyed by language, not just English/Chinese: the
 * platforms generate these phrases in every interface language they ship.
 * Only classify values that are known to be alt text (or text that came from
 * one); never run this over a normal caption.
 */
const GENERATED_ALT_PATTERNS: RegExp[] = [
  // Photo / video credits. English is kept first for the original forms.
  /^photo (?:by|shared by) .+ (?:on|in) /iu,
  /^video by .+ on /iu,
  /^profile picture by .+ on /iu,
  /^(?:foto|vídeo|video|imagen)\s+(?:de|compartid[oa] por|publicad[oa] por)\b.+\s+(?:en|el)\b/iu,
  /^(?:photo|vidéo|image)\s+(?:de|partagée? par|publiée? par)\b.+\s+(?:sur|le)\b/iu,
  /^(?:foto|video|bild)\s+(?:von|geteilt von|gepostet von)\b.+\s+(?:auf|am)\b/iu,
  /^(?:foto|video|immagine)\s+(?:di|condivis[oa] da|pubblicat[oa] da)\b.+\s+(?:su|il)\b/iu,
  /^(?:foto|vídeo|video|imagem)\s+(?:de|compartilhad[oa] por|publicad[oa] por)\b.+\s+(?:em|no)\b/iu,
  /^(?:foto|video|afbeelding)\s+(?:van|gedeeld door)\b.+\s+(?:op)\b/iu,
  /^(?:zdjęcie|film|obraz)\s+(?:autorstwa|udostępnione przez)\b.+\s+(?:na|w)\b/iu,
  /^(?:фото|видео|изображение)\s+(?:от|поделил[а-яё]*)\b.+\s+(?:в|на)\b/iu,
  /^(?:фото|відео|зображення)\s+(?:від|поділив[а-яіїєґ]*ся)\b.+\s+(?:в|на)\b/iu,
  /^(?:foto|video|gambar)\s+(?:oleh|dibagikan oleh)\b.+\s+(?:di|pada)\b/iu,
  /^(?:ảnh|video)\s+(?:của|được chia sẻ bởi)\b.+\s+(?:trên|vào)\b/iu,
  /^(?:صورة|فيديو)\s+.*بواسطة.+(?:على|في)/u,
  /^(?:รูปภาพ|วิดีโอ)โดย.+(?:บน|ใน)/u,

  // "May be an image/photo/... of ..." (and translated forms).
  /^may be (?:an? )?(?:[\p{L}-]+ ){0,3}(?:image|photo|picture|video|illustration|graphic|doodle|cartoon|meme|screenshot|selfie|drawing|painting|collage|poster|carousel|map|chart|diagram|infographic|close-up)\b/iu,
  /^puede(?: que)? ser (?:una? )?(?:imagen|foto|vídeo|video|ilustración|gráfico|gráfica|dibujo|captura|mapa|gráfica)\b/iu,
  /^puede que sea (?:una? )?(?:imagen|foto|vídeo|video|ilustración|gráfico|dibujo|captura|mapa)\b/iu,
  /^(?:peut[- ]être|il s'agit peut[- ]être d')(?: une? )?(?:image|photo|vidéo|illustration|graphique|dessin|capture|plan)\b/iu,
  /^(?:möglicherweise|könnte) (?:ein(?:e)? )?(?:bild|foto|video|grafik|illustration|zeichnung|screenshot|karte)\b/iu,
  /^(?:potrebbe essere|forse) (?:un'?immagine|una foto|un video|un'illustrazione|una grafica|un disegno|uno screenshot|una mappa)\b/iu,
  /^pode ser (?:uma? )?(?:imagem|foto|vídeo|video|ilustração|gráfico|desenho|captura|mapa)\b/iu,
  /^kan (?:een )?(?:afbeelding|foto|video|illustratie|grafiek|tekening|screenshot|kaart)\b/iu,
  /^może (?:być|przedstawiać) (?:zdjęcie|zdjęcie|obraz|film|ilustrację|grafikę|rysunek|zrzut ekranu|mapę)\b/iu,
  /^(?:возможно,? )?(?:на (?:изображении|фото|картинке|видео)|это (?:изображение|фото|иллюстрация|рисунок|скриншот))\b/iu,
  /^(?:можливо,? )?(?:на (?:зображенні|фото|картинці|відео)|це (?:зображення|фото|ілюстрація|малюнок))\b/iu,
  /^(?:bir )?(?:fotoğraf|resim|görsel|video|çizim|ekran görüntüsü) olabilir\b/iu,
  /^có thể là (?:một )?(?:hình ảnh|ảnh|hình vẽ|video|ảnh chụp màn hình)\b/iu,
  /^mungkin (?:ini )?(?:gambar|foto|ilustrasi|video|tangkapan layar)\b/iu,
  /^قد تكون (?:صورة|صورة فوتوغرافية|صورة توضيحية|رسم|لقطة شاشة)/u,
  /^อาจเป็น(?:รูปภาพ|ภาพถ่าย|ภาพประกอบ|วิดีโอ|ภาพหน้าจอ)/u,
  /^(?:画像|写真|圖片|图片|相片|動画|视频|イラスト|図|スクリーンショット)の可能性があります/u,
  /^(?:사진|이미지|동영상|일러스트|그림|스크린샷)일 수 있습니다/u,
  /^可能是.*(?:圖像|圖像|图片|相片|照片|截圖|截图|影片|視頻|视频|插圖|插图|繪圖|绘图)/u,
  /^可能(?:為|为).*(?:圖像|图片|相片|照片|截圖|截图|影片|視頻|视频)/u,
  /^(?:יכול להיות (?:תמונה|צילום|איור|סרטון)|ייתכן שמדובר ב(?:תמונה|צילום))/u,
  /^може да (?:е|става въпрос за) (?:снимка|изображение|фотография|видео|рисунка)/iu,
  /^μπορεί να είναι (?:μια )?(?:εικόνα|φωτογραφία|βίντεο|εικονογράφηση|σχέδιο)/iu,
  /^kan vara (?:en )?(?:bild|foto|video|illustration|teckning|skärmbild)/iu,
  /^saattaa olla (?:kuva|valokuva|kuvitus|video|piirros|näyttökuva)/iu,
  /^kan være (?:et )?(?:billede|foto|billede|video|tegning|skærmbillede)/iu,
  /^(?:kan være|kan vere) (?:et )?(?:bilde|foto|bilde|video|tegning|skjermbilde)/iu,
  /^může (?:jít|se jednat) o (?:obrázek|fotografii|foto|ilustraci|video|kresbu|snímek obrazovky)/iu,
  /^(?:ez lehet|talán) (?:egy )?(?:kép|fotó|illusztráció|videó|rajz)/iu,
  /^poate fi (?:o )?(?:imagine|fotografie|ilustrație|videoclip|desen|captură)/iu,

  // "Text that says ..." (automatic OCR descriptions).
  /^text that says\b/iu,
  /^texto que (?:dice|diz)\b/iu,
  /^texte (?:qui dit|indiquant|disant)\b/iu,
  /^text,? der (?:besagt|sagt|mit der aufschrift)\b/iu,
  /^testo che (?:dice|recita)\b/iu,
  /^tekst (?:waarop staat|met de tekst|die zegt)\b/iu,
  /^tekst o treści\b/iu,
  /^текст (?:на изображении|который гласит|с текстом)\b/iu,
  /^напис (?:на зображенні|тексту|який говорить)\b/iu,
  /^metin(?:de)?\s*[:：]/iu,
  /^văn bản (?:ghi|cho biết)\b/iu,
  /^teks (?:yang|berbunyi|berisi)\b/iu,
  /^نص (?:يقول|مكتوب)/u,
  /^ข้อความ(?:ที่ระบุ|ว่า)/u,
  /^「?.*」?というテキスト/u,
  /^テキストの画像/u,
  /^텍스트가 포함된/u,
  /^文字寫著|^文字写着/u,
];

export function isPlatformGeneratedAlt(value: string): boolean {
  const text = normalizeWhitespace(value);
  return text.length >= 2 && GENERATED_ALT_PATTERNS.some((pattern) => pattern.test(text));
}
