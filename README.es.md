# Aftersee — Memoria de tu feed

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · **Español** · [Français](README.fr.md) · [Deutsch](README.de.md) · [Português (Brasil)](README.pt-BR.md) · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

Aftersee es una extensión del navegador para redes sociales y sitios web en general. Recuerda las publicaciones que te saltas al hacer scroll y las páginas que guardas, y las convierte en un archivo personal que puedes buscar en tu dispositivo.

Funciona en Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu y Douyin. Puedes guardar cualquier otra página tú mismo desde la barra de herramientas o el menú del navegador.

![La biblioteca de Aftersee con publicaciones guardadas, filtros y un calendario](store/screenshots/01-library.png)

## Lo que puedes hacer

* Conserva publicaciones de los feeds que exploras sin tener que darles me gusta ni guardarlas como marcador.
* Guarda los perfiles de autor que visites para volver a encontrarlos en Personas.
* Guarda cualquier página con Guardar esta página.
* Busca en pies de foto, nombres, etiquetas y páginas guardadas.
* Filtra por plataforma, autor, fecha, medios y más.
* Ordena los resultados por Vistas recientemente, más recientes, más antiguas, autor o mejor coincidencia.
* Organiza publicaciones con etiquetas y colecciones, y guarda una búsqueda que quieras revisar de nuevo.
* Reproduce un día de publicaciones en orden.
* Exporta tu archivo o crea una copia de seguridad cifrada protegida con una frase de contraseña.
* Desactiva la captura para plataformas concretas o ponla en pausa por completo.

## Privacidad

Aftersee guarda tu archivo en tu navegador, en tu dispositivo. No hay cuentas, ni sincronización en la nube, ni analíticas, ni publicidad.

La captura automática solo se ejecuta en los feeds que hayas dejado activos. Guardar una página solo lee esa pestaña cuando tú lo pides. Consulta la [política de privacidad](PRIVACY.md) para obtener todos los detalles.

## Idiomas

La interfaz de Aftersee está disponible en 18 idiomas, incluido el español. Al abrirse por primera vez sigue el idioma de tu navegador y puedes cambiarlo en cualquier momento en Ajustes.

## Desarrollo

Requiere Node 20+ y pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Usa `pnpm dev` para una compilación de desarrollo para Chromium o `pnpm dev:firefox` para Firefox.

## Licencia

[MIT](LICENSE)
