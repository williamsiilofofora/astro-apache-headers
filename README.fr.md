# astro-apache-headers

[English](./README.md) · **Français**

[![npm version](https://img.shields.io/npm/v/astro-apache-headers?logo=npm&color=CB3837)](https://www.npmjs.com/package/astro-apache-headers)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D20.19.0-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Astro](https://img.shields.io/badge/Astro-5%20%7C%206%20%7C%207-7C3AED?logo=astro&logoColor=white)](https://astro.build/)
[![CI](https://github.com/williamsiilofofora/astro-apache-headers/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/williamsiilofofora/astro-apache-headers/actions/workflows/ci.yml)


Une intégration Astro pour les **sites statiques hébergés sur un Apache mutualisé** (OVH, o2switch, Hostinger, Infomaniak…). À la construction, elle écrit un `.htaccess` qui envoie :

- un vrai **en-tête HTTP `Content-Security-Policy`**, avec les empreintes SHA-256 de chaque script en ligne, calculées automatiquement ;
- les **en-têtes de sécurité** habituels, tous réglables : HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, Cross-Origin-Opener-Policy, et la suppression de `X-Powered-By` ;
- un **cache long** pour `/_astro/` (fichiers à empreinte) et la revalidation des pages HTML.

Avant d'écrire quoi que ce soit, elle confronte la politique et les fichiers `.htaccess` au HTML construit : les scripts, styles et attributs qu'elle trouve, et les moyens connus par lesquels un `.htaccess` peut supprimer ou restreindre la CSP. Un problème détecté arrête la construction (voir [Contrôles stricts](#contrôles-stricts) pour ce qui est couvert).

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import apacheHeaders from 'astro-apache-headers';

export default defineConfig({
  site: 'https://example.com',
  integrations: [apacheHeaders()],
});
```

## Pourquoi

En statique et sans adaptateur, l'option `security.csp` d'Astro ne peut placer la politique que dans une balise `<meta>`. Une politique en `<meta>` a des limites :

- elle ne peut pas utiliser `frame-ancestors`, `report-uri` ni `sandbox` ;
- elle ne protège ni ce qui précède la balise, ni les réponses qui ne sont pas du HTML.

Les hébergements mutualisés n'ont pas d'adaptateur pour envoyer des en-têtes, mais ils fonctionnent tous avec Apache et des fichiers `.htaccess`. Écrire ce fichier à la main oblige à tenir une liste d'empreintes à jour pour chaque script en ligne de chaque page. L'intégration s'en charge à chaque construction et vérifie le résultat.

## Installation

```sh
npm install astro-apache-headers
```

Ajoutez-la ensuite dans `integrations`, comme ci-dessus. Prérequis :

- Astro 5, 6 ou 7 avec `output: 'static'` ;
- Node 20.19 ou plus récent pour ce paquet. Votre version d'Astro peut en demander davantage : Astro vérifie lui-même Node et s'arrête s'il est trop ancien. Par exemple, Astro 6.0 demande Node 22.12, et Astro 7.4.14 demande Node 22.23.4 ;
- Apache 2.4 avec `mod_headers` et un `AllowOverride` qui autorise `FileInfo` (le cas par défaut en mutualisé).

Versions testées avant publication : Astro 5.0.9, 5.18.2, 6.0.8, 6.4.8, 7.0.9 et 7.4.14 (installées depuis le `.tgz` du paquet), sous Node 22.23 et, pour Astro 5, sous Node 20.19.0. Le site de test et les vérifications avec Apache et Chromium tournent avec Astro 7.4.

## Ce qui est produit

`dist/.htaccess` (vos propres règles de `public/.htaccess` sont conservées, voir plus bas) :

```apache
# BEGIN astro-apache-headers
# Generated at build time by astro-apache-headers 0.1.6.
# Anything between these two markers is overwritten on every build.
<IfModule mod_headers.c>
  Header always set Content-Security-Policy "default-src 'self'; script-src 'self' 'sha256-glJu…' 'sha256-yOX5…'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests"
  Header always set Strict-Transport-Security "max-age=31536000"
  Header always set X-Frame-Options "DENY"
  Header always set X-Content-Type-Options "nosniff"
  Header always set Referrer-Policy "strict-origin-when-cross-origin"
  Header always set Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
  Header always set Cross-Origin-Opener-Policy "same-origin"
  # Do not advertise the PHP version
  Header always unset X-Powered-By
  Header unset X-Powered-By
  # HTML pages: always revalidate, so a new deployment is seen at once
  <FilesMatch "\.html?$">
    Header set Cache-Control "no-cache"
  </FilesMatch>
</IfModule>
# END astro-apache-headers
```

`dist/_astro/.htaccess` :

```apache
<IfModule mod_headers.c>
  Header set Cache-Control "public, max-age=31536000, immutable"
</IfModule>
```

La règle de cache se trouve dans un `.htaccess` propre au dossier des fichiers à empreinte. Elle fonctionne donc quels que soient vos réglages `base` et `build.assets`. Ce dossier doit être un sous-dossier du dossier de sortie : `.`, `..` ou un chemin absolu arrêtent la construction avant toute écriture.

## Votre `.htaccess` existant

Placez vos propres règles (redirections, `ErrorDocument`, `mod_expires`, compression…) dans `public/.htaccess`. Astro le copie dans `dist/`, puis l'intégration :

- **remplace** le contenu situé entre `# BEGIN astro-apache-headers` et `# END astro-apache-headers`, si vous avez placé ces deux repères dans votre fichier (pour choisir l'emplacement du bloc). Ils doivent être au premier niveau du fichier, pas dans une section `<Files>`, `<If>`, `<IfModule>`… : sinon les en-têtes ne s'appliqueraient pas à tout le site, et la construction s'arrête ;
- sinon, **ajoute** le bloc à la fin du fichier.

Rien n'est modifié en dehors des repères. Relancer la construction produit le même fichier.

Si vos propres règles touchent aussi un en-tête géré par l'intégration, la construction s'arrête et indique la ligne, avec son numéro dans votre `public/.htaccess`. Cela vaut pour un `Content-Security-Policy` ou un `X-Frame-Options` écrit à la main, mais aussi pour un `Header unset`, `edit` ou `append` sur la CSP générée, avec ou sans deux-points après le nom : placé après le bloc, un `unset` supprime la CSP dans Apache. Supprimez cette ligne ou désactivez l'option correspondante.

Les `.htaccess` des sous-dossiers (copiés depuis `public/blog/.htaccess`, par exemple) s'appliquent par-dessus celui de la racine. La même règle y vaut pour la CSP, et chaque ligne y est vérifiée, repères compris, puisque l'intégration ne réécrit pas ces fichiers. Pour les autres en-têtes gérés, une surcharge propre à un dossier est signalée par un avertissement.

Pour conserver une CSP écrite par vous-même, mettez `csp: false` : vos lignes sont alors laissées telles quelles et les autres en-têtes sont toujours générés.

## Options

Toutes les options sont facultatives. `false` désactive un en-tête.

```js
apacheHeaders({
  csp: {
    directives: {
      'img-src': ["'self'", 'data:', 'https://images.example.com'],
      'connect-src': "'self' https://api.example.com",
      'upgrade-insecure-requests': false,   // retire une directive par défaut
    },
    hashScripts: true,       // empreintes des <script> en ligne (par défaut)
    hashStyles: false,       // empreintes des <style> en ligne (voir « Styles »)
    algorithm: 'sha256',     // ou 'sha384', 'sha512'
    reportOnly: false,       // envoie Content-Security-Policy-Report-Only
    allowUnsafeEval: false,  // accepte 'unsafe-eval' en mode strict
    replaceDefaults: false,  // part d'une politique vide au lieu des valeurs par défaut
  },
  hsts: { maxAge: 31536000, includeSubDomains: false, preload: false },
  frameOptions: 'DENY',                        // ou 'SAMEORIGIN'
  contentTypeOptions: true,                    // X-Content-Type-Options: nosniff
  referrerPolicy: 'strict-origin-when-cross-origin',
  permissionsPolicy: { camera: [], microphone: [], geolocation: [], payment: [], usb: [] },
  crossOriginOpenerPolicy: 'same-origin',
  removePoweredBy: true,
  headers: { 'Cross-Origin-Resource-Policy': 'same-origin' }, // tout autre en-tête (false = supprimé)
  cache: { immutableAssets: true, html: 'no-cache' },
  strict: true,
  onGenerated(result) { /* result.policy, result.scriptHashes, result.issues… */ },
});
```

### Politique par défaut

| Directive | Valeur par défaut |
| --- | --- |
| `default-src` | `'self'` |
| `script-src` | `'self'` + empreintes des scripts en ligne |
| `style-src` | `'self' 'unsafe-inline'` |
| `img-src` | `'self' data:` |
| `font-src`, `connect-src` | `'self'` |
| `object-src` | `'none'` |
| `base-uri`, `form-action` | `'self'` |
| `frame-ancestors` | `'none'` |
| `upgrade-insecure-requests` | (activée) |

Si vous définissez `script-src-elem`, les empreintes y sont ajoutées à la place. Si vous retirez `script-src`, elle est recréée à partir de `default-src`.

### Permissions-Policy

Passez un objet ; chaque fonctionnalité reçoit la liste des origines autorisées :

```js
permissionsPolicy: { geolocation: ["'self'", 'https://maps.example.com'], camera: [], fullscreen: '*' }
// → geolocation=(self "https://maps.example.com"), camera=(), fullscreen=*
```

Une chaîne brute est aussi acceptée.

## Contrôles stricts

L'intégration confronte la politique au HTML qu'elle doit protéger : chaque script en ligne, élément `<style>`, attribut `style="…"`, gestionnaire d'événement, script et feuille de style externes trouvés dans les pages construites. Elle signale les incompatibilités qu'elle sait détecter (listées ci-dessous) ; elle ne peut pas prouver qu'une politique ne cassera jamais rien, alors parcourez quand même le site une fois avec les outils de développement ouverts.

Avec `strict: true` (par défaut), la construction s'arrête si l'un de ces contrôles échoue, et rien n'est écrit. Avec `strict: false`, ils sont signalés comme avertissements et les fichiers sont écrits.

**Toujours bloquant, même avec `strict: false`** (écrire serait dangereux ou impossible) : options inutilisables, dossier d'assets qui n'est pas un sous-dossier du dossier de sortie, repères cassés, et `.htaccess` à écrire qui est un lien symbolique ou qui a plusieurs liens physiques.

**Syntaxe de la politique**

- Nom de directive inconnu (détecte les fautes de frappe comme `scrpit-src`).
- Valeurs invalides ou absentes pour les directives qui ne sont pas des listes de sources : `require-trusted-types-for` (exige `'script'`), `report-to` (exige un nom de point de collecte), `report-uri` (exige des références d'URL acceptées par l'analyseur d'URL de Node, absolues ou relatives comme `/csp-report`), `webrtc` (exige `'allow'` ou `'block'`), options de `sandbox`, noms de `trusted-types`.
- Un élément de tableau qui contient une espace (`['\'self\' data:']`) : il serait écrit comme plusieurs valeurs.
- Mot-clé sans guillemets : `self` au lieu de `'self'` est lu comme un nom de domaine.
- `'none'` associé à d'autres sources (il est alors ignoré).
- Virgule, point-virgule, guillemet double ou caractère de contrôle dans une source.

**Sûreté des scripts**

- `'unsafe-inline'`, `'unsafe-eval'`, `*`, `http:`, `https:` ou `data:` dans `script-src`.
- Ni `script-src` ni `default-src`.

**Ce que le navigateur bloquerait**

- Chaque `<script>` en ligne doit être autorisé par la directive qui s'applique à lui (`script-src-elem`, puis `script-src`, puis `default-src`) : par son empreinte (dans n'importe quel algorithme), son nonce, ou `'unsafe-inline'` quand aucune empreinte ni aucun nonce ne le fait ignorer. Les règles de spéculation en ligne (`<script type="speculationrules">`) sont aussi autorisées par `'inline-speculation-rules'`. C'est vérifié même avec `hashScripts: false`, pour les empreintes écrites à la main.
- Chaque élément `<style>` de la même façon (`style-src-elem`, puis `style-src`, puis `default-src`).
- Chaque attribut `style="…"` (`style-src-attr`, puis `style-src`, puis `default-src`) et chaque gestionnaire d'événement comme `onclick="…"` (`script-src-attr`, puis `script-src`, puis `default-src`) : autorisés par `'unsafe-inline'`, ou par `'unsafe-hashes'` accompagné de l'empreinte de cette valeur exacte. Seuls les vrais attributs de gestionnaire d'événement comptent (liste issue de Chromium, plus les événements tactiles et d'animation SVG) : un attribut comme `once="…"` n'en est pas un.
- URL `javascript:`.
- `sandbox` sans `allow-scripts` alors que le site a des scripts : aucun script ne s'exécuterait.
- Scripts et feuilles de style externes venant d'une source non autorisée, par exemple un script de statistiques oublié dans `script-src`. Les URL relatives sont résolues depuis l'adresse de chaque page (`docs/index.html` est servie à `/docs/`), en tenant compte du `base` d'Astro. Les chemins sont comparés en respectant la casse. Avec `'strict-dynamic'`, les hôtes et `'self'` ne suffisent pas pour un script déclaré dans le HTML : le validateur vérifie son nonce ou ses empreintes `integrity`.
- Une balise `<base href>` refusée par `base-uri` : les navigateurs l'ignorent, et les URL sont alors résolues depuis l'adresse de la page.

**Les fichiers `.htaccess`**

- Hors du bloc généré, toute directive `Header` sur l'en-tête CSP généré (`set`, `unset`, `edit`, `append`…), dans le `.htaccess` de la racine ou dans celui d'un sous-dossier, ainsi qu'une seconde politique. `Header echo` prend une expression régulière et recopie dans la réponse les en-têtes correspondants envoyés par le client : un motif qui peut couvrir un en-tête géré est refusé. Seul un sous-ensemble simple de la syntaxe PCRE est analysé (caractères littéraux, `.`, `^`, `$`, `|`, groupes, classes de caractères, intervalles entre deux caractères simples, `\d \w \s`, quantificateurs ordinaires) ; toute autre construction, comme les classes POSIX du type `[[:alpha:]]`, est signalée comme non vérifiable, car son sens ne pourrait pas être reproduit avec certitude. Comme le client choisit la casse des noms d'en-têtes qu'il envoie, les motifs sont testés sans tenir compte de la casse ; une classe négative contenant des lettres (`[^x]`) couvrirait alors moins de noms que dans Apache, elle est donc aussi signalée comme non vérifiable. Les noms d'en-têtes sont comparés comme le fait Apache : sans tenir compte de la casse, avec ou sans deux-points final (`Content-Security-Policy:`).
- Dans le `.htaccess` de la racine, un autre en-tête géré fixé hors du bloc. Dans le `.htaccess` d'un sous-dossier, c'est seulement un avertissement (une surcharge propre à un dossier peut être voulue).
- Des repères placés dans une section (`<Files>`, `<If>`, `<IfModule>`…) : les en-têtes ne s'appliqueraient qu'à une partie du site, voire à rien.
- Dans les `.htaccess` des sous-dossiers, que l'intégration ne réécrit pas, les repères n'ont aucun sens particulier : chaque ligne est vérifiée.
- Un `.htaccess` qui est un lien symbolique, et les dossiers ou pages qui sont des liens symboliques (ils ne sont pas analysés).
- La valeur de la CSP relue dans le fichier diffère de celle calculée.
- Une ligne de plus de 8 191 octets. Au-delà de cette limite, Apache répond à toutes les requêtes par une erreur 500 (« Line too long ») ; elle a été mesurée sur Apache 2.4.58.
- Des valeurs invalides pour le préchargement HSTS, Referrer-Policy et Cross-Origin-Opener-Policy.

Avertissements, qui n'arrêtent jamais la construction :

- `security.csp` d'Astro est aussi activé (deux politiques s'appliqueraient, et une ressource doit passer les deux).
- Mode « report-only ».
- `object-src` ou `base-uri` absents.
- Une liste de sources vide (elle bloque tout ; `'none'` le dit explicitement).
- Des empreintes ou des nonces à côté de `'unsafe-inline'` (les navigateurs ignorent alors `'unsafe-inline'`).
- Un script externe autorisé seulement par les empreintes de son attribut `integrity` : CSP niveau 3 le permet quand *toutes* les empreintes reconnues de l'attribut figurent dans la politique, et Chromium l'applique, mais d'autres navigateurs peuvent ne pas le faire. S'il en manque une, c'est une erreur (Chromium bloque le script).
- Un caractère encodé comme `%2F` dans un chemin, que les navigateurs traitent différemment : bloqué selon la règle de CSP niveau 3, autorisé par Chromium.

**Limites connues :** les gestionnaires d'événements et les attributs `style` sont vérifiés valeur par valeur, mais ce que JavaScript insère pendant l'exécution n'est pas visible par un contrôle fait à la construction.

### Subtilités d'Apache prises en charge

- `%` est écrit `%%` : `mod_headers` lit `%` comme un code de format, et un `%` isolé (dans une URL encodée, par exemple) fait répondre Apache par une erreur 500 à toutes les requêtes.
- Les valeurs qui contiennent des guillemets doubles, comme les origines de Permissions-Policy, sont entourées de guillemets simples.
- Les en-têtes de sécurité utilisent `Header always` : les pages d'erreur (404, 403…) sont protégées aussi.
- `X-Powered-By` est retiré des deux tables d'en-têtes d'Apache, car PHP l'ajoute dans la table « en cas de succès ».

## Styles

Selon `build.inlineStylesheets`, Astro peut placer des éléments `<style>` dans les pages. La valeur par défaut `style-src 'self' 'unsafe-inline'` les autorise. Pour utiliser des empreintes à la place :

```js
apacheHeaders({
  csp: { hashStyles: true, directives: { 'style-src': "'self'" } },
});
```

Retirez alors `'unsafe-inline'` de `style-src` : les navigateurs l'ignorent dès qu'une empreinte est présente, garder les deux est donc trompeur (les contrôles le signalent). Les attributs `style="…"` ne sont pas couverts par ces empreintes. Pour autoriser quelques valeurs connues, utilisez `'style-src-attr': "'unsafe-hashes' 'sha256-…'"` avec l'empreinte de chaque valeur exacte ; pour les autoriser toutes, `'style-src-attr': "'unsafe-inline'"`.

## Retraitement du HTML après `astro build`

Si un autre script modifie le HTML après Astro (minification, renommage, suppression des commentaires), les empreintes doivent être calculées après lui. Utilisez la ligne de commande à la fin de ce script, à la place de l'intégration :

```sh
astro build && node scripts/postbuild.mjs && astro-apache-headers dist --site https://example.com
```

Si le site est servi sous un chemin, ajoutez `--base /blog/` (par défaut, le chemin de `--site`). La commande lit ses options dans `apache-headers.config.mjs` (export par défaut) ou dans le fichier indiqué par `--config <fichier>`. `--check` calcule et contrôle sans rien écrire. Elle se termine avec le code 1 si un contrôle échoue.

La même fonction est disponible en JavaScript :

```js
import { generateApacheHeaders } from 'astro-apache-headers';
await generateApacheHeaders({ outDir: 'dist', site: 'https://example.com', options: { /* … */ } });
```

## À savoir

- **Une seule politique pour tout le site.** Elle contient les empreintes de tous les scripts en ligne de toutes les pages. C'est ce qui permet aux navigations `<ClientRouter />` de fonctionner : la politique de la première page reste en vigueur quand les scripts de la page suivante s'exécutent.
- **Sortie statique uniquement.** Le HTML rendu à la demande ne peut pas être haché à la construction. En mode strict, la construction s'arrête si le projet utilise `output: 'server'`.
- **Le paquet ne génère pas de nonce.** Un nonce doit changer à chaque réponse, ce qu'un fichier statique ne permet pas. Les nonces déjà présents dans le HTML sont reconnus lors de la validation, mais pour un site statique, privilégiez les empreintes.
- **Beaucoup de scripts en ligne différents font une longue ligne.** La politique contient une empreinte par contenu de script *distinct* : le même script sur 100 pages compte une fois, et un long script ne prend pas plus de place qu'un court. En SHA-256, chaque empreinte occupe environ 54 octets : environ 140 scripts en ligne distincts remplissent une ligne de 8 191 octets (SHA-384 et SHA-512 : environ 74 et 98 octets). Le contrôle arrête la construction avant. Si vous en approchez, déplacez dans des fichiers les scripts dont le contenu change d'une page à l'autre, comme ceux qui embarquent des données propres à chaque page.
- **`mod_headers` absent ?** Le bloc est entouré de `<IfModule mod_headers.c>` : le site continue de fonctionner, mais aucun en-tête n'est envoyé. Vérifiez une fois après la mise en ligne :
  ```sh
  curl -sI https://example.com/ | grep -i content-security-policy
  ```
- **HSTS.** N'activez `includeSubDomains` que si tous les sous-domaines fonctionnent en HTTPS. N'activez `preload` qu'en connaissance de cause : sortir de la liste de préchargement des navigateurs prend des mois.
- **Mise en place progressive.** Commencez avec `csp: { reportOnly: true }`, parcourez le site avec les outils de développement ouverts, puis retirez `reportOnly`.

## Développement

```sh
npm install
npm test             # tests unitaires + constructions du site Astro de test
npm run test:apache  # même site servi par un vrai Apache 2.4, vérifié par requêtes HTTP et avec Chromium,
                     # et chaque verdict du validateur comparé à ce que Chromium bloque réellement
npm run test:pack    # npm pack, puis installation du .tgz dans des sites Astro 5, 6 et 7 neufs hors du dépôt, build, CLI
npm run test:pack -- --astro 5.0.9,7.4.14   # idem, pour des versions d'Astro choisies
```

Les scripts fonctionnent sous Windows, macOS et Linux (aucune commande shell, aucun shell lancé). `npm pack` construit `dist/` tout seul (`prepack`). Pour chaque version majeure, `test:pack` installe l'Astro le plus récent qui accepte votre Node. Le site de test utilise Astro 7.4, qui demande Node 22.23.4 ou plus ; avec un Node plus ancien, les tests Astro s'arrêtent sur un message unique qui le dit.

`test:apache` nécessite Apache 2.4 (`apache2` ou `httpd` ; `APACHE_BIN` et `APACHE_MODULES` pour désigner une installation précise). Les tests navigateur nécessitent aussi un Chromium que `playwright-core` peut lancer (`CHROMIUM_PATH`). Sans eux, ces tests sont signalés comme ignorés ; avec `AAH_REQUIRE_APACHE=1` et `AAH_REQUIRE_BROWSER=1`, l'absence d'Apache ou de Chromium fait échouer la commande. Sous Windows avec Laragon, par exemple (adaptez le dossier de version) :

```powershell
$env:APACHE_BIN = "C:\laragon\bin\apache\httpd-2.4.62-240904-win64-VS17\bin\httpd.exe"
$env:APACHE_MODULES = "C:\laragon\bin\apache\httpd-2.4.62-240904-win64-VS17\modules"
npm run test:apache
```

Ces tests vérifient que :

- chaque en-tête arrive tel que calculé, sur les pages, les URL de dossier, les fichiers de `/_astro/` et la page 404 ;
- chaque script, en ligne ou regroupé par Astro, s'exécute sans violation CSP, y compris après une navigation `<ClientRouter />` ;
- un script injecté après la construction est bloqué ;
- un `unset` placé après le bloc généré supprime réellement la CSP dans Apache, et la construction le refuse ;
- la limite de 8 191 octets par ligne correspond au vrai Apache.

## Licence

[MIT](./LICENSE)
