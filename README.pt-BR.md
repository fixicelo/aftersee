# Aftersee — Memória do feed

[English](README.md) · [繁體中文](README.zh-Hant.md) · [简体中文](README.zh-Hans.md) · [日本語](README.ja.md) · [한국어](README.ko.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · **Português (Brasil)** · [Italiano](README.it.md) · [Русский](README.ru.md) · [العربية](README.ar.md) · [हिन्दी](README.hi.md) · [বাংলা](README.bn.md) · [اردو](README.ur.md) · [Bahasa Indonesia](README.id.md) · [Türkçe](README.tr.md) · [Tiếng Việt](README.vi.md)

O Aftersee é uma extensão de navegador para redes sociais e para a web em geral. Ele lembra os posts que você rola e as páginas que você salva, transformando-os em um arquivo pessoal pesquisável no seu dispositivo.

Funciona no Facebook, Instagram, Threads, X, Xiaohongshu, Reddit, Hacker News, Substack, Bluesky, YouTube, Weibo, Zhihu e Douyin. Você pode salvar qualquer outra página pela barra de ferramentas ou pelo menu do navegador.

![A biblioteca do Aftersee mostrando posts salvos, filtros e um calendário](store/screenshots/01-library.png)

## O que você pode fazer

* Guarde posts dos feeds que você navega sem precisar curti-los ou salvá-los nos favoritos.
* Salve perfis de autores que você visita para encontrá-los novamente em Pessoas.
* Salve qualquer página com Salvar esta página.
* Pesquise em legendas, nomes, hashtags e páginas salvas.
* Filtre por plataforma, autor, data, mídia e mais.
* Ordene os resultados por Vistos recentemente, mais recentes, mais antigos, autor ou melhor correspondência.
* Organize posts com tags e coleções, e salve uma busca que você queira revisitar.
* Reproduza um dia de posts em ordem.
* Exporte seu arquivo ou crie um backup criptografado protegido por uma frase secreta.
* Desative a captura para plataformas individuais ou pause-a completamente.

## Privacidade

O Aftersee mantém seu arquivo no navegador, no seu dispositivo. Não há conta, sincronização na nuvem, análise de dados nem publicidade.

A captura automática só é executada nos feeds que você manteve ativados. Salvar uma página lê essa aba somente quando você pede. Consulte a [política de privacidade](PRIVACY.md) para ver todos os detalhes.

## Idiomas

A interface do Aftersee está disponível em 18 idiomas, incluindo português (Brasil). Ela segue o idioma do navegador na primeira inicialização e pode ser alterada a qualquer momento em Configurações.

## Desenvolvimento

Requer Node 20+ e pnpm.

```sh
pnpm install
pnpm compile
pnpm build
pnpm build:firefox
```

Use `pnpm dev` para uma compilação de desenvolvimento para Chromium ou `pnpm dev:firefox` para Firefox.

## Licença

[MIT](LICENSE)
