# Coop — Cartes sociétaires avec QR code

Objectif : imprimer des cartes papier avec QR code, rattacher chaque carte à un email / téléphone, distinguer deux statuts (adhérent / sociétaire), relier le tout à un Google Sheet synchronisé avec Open Collective, et pouvoir scanner une carte au comptoir pour voir les contributions mensuelles.

Choix : tout tient dans un Google Sheet + un Google Apps Script. Pas de serveur, pas d'hébergement, coût 0 €.

---

## 1. Le Google Sheet, source de vérité

Un seul fichier, trois onglets.

- **Sociétaires** : `id` (UUID aléatoire, jamais un numéro séquentiel), `nom`, `email`, `téléphone`, `statut` (`adhérent` ou `sociétaire`), `date_carte`, optionnellement `oc_slug`.
- **Contributions** : rempli automatiquement depuis Open Collective. Colonnes `date`, `email`, `montant`, `devise`, `palier`, `fréquence`.
- **Config** : slug du collectif, nombre de mois affichés, etc.

Le statut vit dans la feuille, pas dans le QR code. Changer un statut = changer une cellule, pas besoin de réimprimer.

## 2. Synchro Open Collective → Sheet

Open Collective expose une API GraphQL : `https://api.opencollective.com/graphql/v2`.
Un Apps Script avec un déclencheur quotidien va chercher les transactions récentes et les écrit dans l'onglet Contributions.

```graphql
query ($slug: String!, $dateFrom: DateTime) {
  account(slug: $slug) {
    transactions(type: CREDIT, kind: CONTRIBUTION, dateFrom: $dateFrom, limit: 500) {
      nodes {
        createdAt
        amount { value currency }
        fromAccount { name slug ... on Individual { email } }
        order { frequency tier { name } }
      }
    }
  }
}
```

- Token personnel Open Collective : réglages du compte, section développeurs.
- Stocker le token dans `PropertiesService.getScriptProperties()`, jamais dans la feuille ni dans le code.
- Rapprochement sociétaire ↔ contribution par email.
- **À vérifier** : l'email du contributeur n'est renvoyé que si le token appartient à un admin du collectif. Tester dans l'explorateur GraphQL avant de construire dessus. Secours : colonne `oc_slug` dans Sociétaires.
- Bonus : si les paliers Open Collective correspondent à adhérent / sociétaire, le script peut préremplir le statut.

## 3. QR code et page de scan

Le QR encode une URL vers le même Apps Script déployé en application web :

```
https://script.google.com/macros/s/XXXX/exec?id=<uuid-du-sociétaire>
```

Deux routes :
- sans paramètre → page de scan pour le comptoir (lecteur USB) ;
- avec `?id=` → fiche du sociétaire (cas du scan au téléphone).

```javascript
function doGet(e) {
  if (!e.parameter.id) {
    return HtmlService.createHtmlOutputFromFile('scan');
  }
  const member = findMember(e.parameter.id);
  if (!member) return HtmlService.createHtmlOutput('Carte inconnue');
  const contribs = contributionsFor(member.email, 6);
  const tpl = HtmlService.createTemplateFromFile('card');
  tpl.member = member;
  tpl.contribs = contribs;
  return tpl.evaluate();
}

function lookup(id) {
  const member = findMember(id);
  if (!member) throw new Error('Carte inconnue');
  const contribs = contributionsFor(member.email, 6);
  return {
    prenom: member.prenom,
    statut: member.statut,
    aJourCeMois: contribs.some(c => c.mois === moisCourant()),
    contribs,
  };
}
```

Déploiement : « exécuter en tant que moi », accès « tout le monde ayant le lien ».
La sécurité repose sur l'UUID impossible à deviner et sur la sobriété de la page : afficher statut et état du mois, jamais l'email ni le téléphone.

## 4. Page comptoir avec lecteur USB

Le lecteur USB se comporte comme un clavier : il tape le contenu du QR code puis envoie Entrée. La page garde un champ texte avec le focus, extrait l'id et affiche le résultat sans rechargement.

```html
<input id="scan" autofocus autocomplete="off" placeholder="Scannez une carte…">
<div id="result"></div>

<script>
  const input = document.getElementById('scan');
  const result = document.getElementById('result');

  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const raw = input.value.trim();
    const id = (raw.match(/id=([0-9a-f-]{36})/i) || [, raw])[1];
    input.value = '';
    result.textContent = 'Recherche…';
    google.script.run
      .withSuccessHandler(render)
      .withFailureHandler(() => result.textContent = 'Carte inconnue')
      .lookup(id);
  });

  // Le focus ne doit jamais quitter le champ.
  document.addEventListener('click', () => input.focus());
  input.addEventListener('blur', () => setTimeout(() => input.focus(), 0));

  function render(m) {
    result.innerHTML = `
      <h1 class="${m.statut}">${m.prenom} · ${m.statut.toUpperCase()}</h1>
      <p class="${m.aJourCeMois ? 'ok' : 'ko'}">
        ${m.aJourCeMois ? 'À jour ce mois-ci' : 'Pas de contribution ce mois-ci'}
      </p>
      <ul>${m.contribs.map(c => `<li>${c.mois} — ${c.montant} €</li>`).join('')}</ul>`;
  }
</script>
```

### L'« app » = un raccourci Chrome

Sur l'URL de l'Apps Script, dans Chrome ou Edge : menu ⋮ → « Caster, enregistrer et partager » → « Installer la page en tant qu'application » (ou « Créer un raccourci » avec « Ouvrir dans une fenêtre »).
Résultat : une icône dans le Dock / la barre des tâches, une fenêtre sans barre d'adresse, lançable au démarrage. Ce n'est pas une vraie PWA (Apps Script ne sert pas de manifeste), mais pour un poste de comptoir ça ne change rien.

### Pièges du lecteur USB

- **Disposition clavier AZERTY** : le lecteur émule un clavier QWERTY par défaut, donc chiffres et `:` `/` ressortent faux. Scanner le code-barres « French keyboard » de la notice du lecteur, puis tester dans un éditeur de texte : l'URL doit apparaître exactement.
- **Suffixe Entrée** : la plupart des lecteurs l'envoient par défaut, sinon code-barres de configuration dans la notice.
- **Matériel** : lecteur 2D filaire (les 1D ne lisent pas les QR), 25 à 40 €. Un modèle sur socle mains libres est pratique au comptoir.

## 5. Impression des cartes

Page HTML statique avec `qrcode.js`, qui lit un export CSV de l'onglet Sociétaires et génère une grille de cartes au format 85,6 × 54 mm (`@page`, `page-break-inside: avoid`). Couleur ou bandeau différent selon le statut. Impression navigateur → PDF → imprimeur ou papier épais.

Prévisualisation rapide dans le Sheet, sans code :

```
=IMAGE("https://api.qrserver.com/v1/create-qr-code/?size=300x300&data=" & ENCODEURL(url))
```

## 6. Fonctionnement au quotidien

1. Nouveau sociétaire : ajouter une ligne dans Sociétaires, menu Apps Script « Générer l'id » remplit l'UUID.
2. Réimprimer la page de cartes filtrée sur les nouveaux.
3. Chaque jour, le script rapatrie les contributions Open Collective.
4. Au comptoir : scan au lecteur USB ou au téléphone, la fiche s'affiche en une seconde.

## 7. Points de vigilance

- **RGPD** : emails et téléphones dans une feuille Google. Partage restreint, jamais affichés sur la page scannée.
- **Doublon d'email** : si un sociétaire paie avec un autre email que celui de la feuille, le rapprochement échoue. Colonne `oc_slug` en secours.
- **Quotas Apps Script** : largement suffisants pour une petite boutique.
- **Alternative** : AppSheet (no-code Google) se branche sur le Sheet avec un bouton « scanner » natif. Utile seulement si plusieurs personnes tiennent le comptoir et préfèrent une vraie appli.

## Prochaine étape

Écrire le script Apps Script complet : `doGet` avec les deux routes, `lookup`, la synchro Open Collective, le gabarit HTML de la page de scan et celui de la fiche sociétaire.

---

# Prototype : app de scan (GitHub Pages)

Première brique, sans Apps Script : une page web statique dans [`docs/`](docs/), servie par GitHub Pages, installable sur un téléphone comme une app.

- **URL** : https://coopdemenil.github.io/ (le dépôt s'appelle `coopdemenil.github.io` : c'est ce nom qui fait que GitHub Pages sert `docs/` à la racine du domaine ; les anciennes adresses `https://coopdemenil.github.io/scan/…` sont redirigées par [`docs/404.html`](docs/404.html), les QR déjà imprimés ou partagés restent valables)
- **Pages** :
  - `/` ([`docs/index.html`](docs/index.html)) : l'accueil de la Coop, avec un lien vers Coop Scan, la liste des cartes et Open Collective.
  - `/scanner` ([`docs/scanner.html`](docs/scanner.html)) : le scanner. L'accueil y renvoie automatiquement dans deux cas : une adresse avec `?id=` (les QR codes des cartes pointent vers `/?id=<pseudo>`, ils restent donc valables) et l'app « Scanner » installée, qui démarre sur le scanner.
  - `/cartes` et `/membre` : voir plus bas.
- **Source unique** : l'onglet **Transactions** du Google Sheet, qui contient l'export CSV des transactions Open Collective. Aucun autre onglet n'est lu.
- **Identifiant d'une carte** : le pseudo Open Collective du contributeur, colonne « Opposite Account Handle » (ex. `max73`). C'est ce que le QR code encode, sous la forme `https://coopdemenil.github.io/?id=max73`.
- **Ce qu'affiche l'app après un scan** : le nom du contributeur, son palier, réduit à deux valeurs : « Cotisation mensuelle » dès que la description Open Collective se termine par un palier entre parenthèses (« Cotisation mensuelle », « Précaires, étudiants, RSA… », etc.), sinon « Don ponctuel », « À jour ce mois-ci » ou « Pas de contribution ce mois-ci », la date et le montant de la dernière contribution, et le montant net des 6 derniers mois.
- **Route `?id=<pseudo>`** : affiche directement la fiche, pour un QR scanné avec l'app caméra native du téléphone.
- **Cartes de test** : https://coopdemenil.github.io/cartes liste les sociétaires avec leur QR, une recherche par nom ou pseudo, et ouvre la fiche d'un sociétaire au toucher.

## Règles de calcul

- Seules les lignes `Kind = CONTRIBUTION` comptent.
- Les remboursements (`Credit/Debit = DEBIT`, montant négatif) se soustraient du mois où ils tombent. Un mois est « payé » si son montant net est positif.
- Si la colonne « Is Reversed » existe et est remplie, la ligne est ignorée.
- Le nom d'un sociétaire vient de sa contribution créditée la plus récente. Dans la liste des cartes, son palier est toujours « Cotisation mensuelle » : un sociétaire qui a cotisé puis fait un don ponctuel en dernier n'apparaît pas en « Don ponctuel ».
- Seuls les pseudos ayant au moins une cotisation mensuelle créditée sont sociétaires. Un pseudo qui n'a fait que des dons ponctuels n'a pas de carte : il n'apparaît pas dans la liste des cartes et son scan affiche « Pas sociétaire ».

## Rendre le Sheet lisible par l'app

L'app lit l'onglet via l'export CSV public, sans clé ni serveur. Il faut donc :

1. Ouvrir le Sheet → **Partager** → « Accès général » → **Tous les utilisateurs disposant du lien** → rôle **Lecteur**.
2. Un onglet nommé exactement `Transactions`, avec au minimum les colonnes `Effective Date & Time`, `Amount Single Column`, `Opposite Account Handle`, `Opposite Account Name`, `Credit/Debit`, `Kind`, `Description`. L'export CSV d'Open Collective importé tel quel convient.
3. L'identifiant du Sheet et le nom de l'onglet ne sont pas dans le code : ils sont chiffrés dans [`docs/config.js`](docs/config.js), voir ci-dessous.

Pour mettre à jour les données : réexporter les transactions depuis Open Collective et réimporter le CSV dans l'onglet (Fichier → Importer → Remplacer la feuille active). La synchro automatique par Apps Script décrite plus haut remplacera cette étape manuelle.

Point RGPD : avec le mode « lien public », toute personne connaissant l'URL du Sheet peut lire la liste des contributeurs et leurs montants. Les noms sont les pseudos publics Open Collective, il n'y a ni email ni téléphone. La version Apps Script décrite plus haut remplace ce partage public par un script qui lit la feuille à la place de l'utilisateur.

## Partager une carte de sociétaire

Sur la fiche d'un sociétaire (après un scan ou en touchant sa carte), le bouton **Partager la carte** ouvre la feuille de partage du téléphone (Messages, WhatsApp, email…) ou, à défaut, copie le lien.

Le lien mène à [`docs/membre.html`](docs/membre.html) : une carte autonome avec le nom, « Sociétaire depuis », la fleur et le QR code du sociétaire. Tout est dans l'adresse (`?id=<pseudo>&n=<nom>&d=<date>`) : la page ne demande **pas** de mot de passe et ne lit aucune donnée. Le QR est généré dans la page et la carte reste affichable hors ligne une fois ouverte.

Le sociétaire l'ajoute à son écran d'accueil : sous la carte, le lien « Ajouter la carte à l'écran d'accueil » ouvre une fenêtre d'explications, iPhone ou Android selon son téléphone. La page n'a pas de manifeste, pour que l'icône rouvre sa carte et non le scanner. Sur l'écran d'accueil, la carte s'appelle « Carte » avec le logo de la Coop ; l'app s'appelle « Scanner » avec la fleur seule. Ce lien ne donne accès à rien d'autre : scanner le QR mène au scanner, qui demande le mot de passe.

## Mot de passe d'accès

L'app demande un mot de passe à l'ouverture. Il ne sert pas seulement à masquer l'écran : il dérive une clé (PBKDF2, 310 000 itérations) qui déchiffre [`docs/config.js`](docs/config.js), lequel contient l'identifiant du Sheet chiffré en AES-GCM. Sans le mot de passe, l'app ne connaît pas l'adresse des données. Le mot de passe n'est stocké nulle part dans le dépôt.

- Changer le mot de passe, ou pointer vers un autre Sheet :

  ```
  node scripts/make-config.mjs 'nouveau mot de passe' <sheetId ou URL du Sheet> [nomOnglet]
  ```

  puis incrémenter la version du cache dans [`docs/sw.js`](docs/sw.js), committer et fusionner. Les appareils déjà connectés devront ressaisir le mot de passe.
- « Se souvenir sur cet appareil » garde la clé dérivée dans le navigateur. « Se déconnecter » l'efface.

Limites à connaître : la page est publique, donc quelqu'un peut télécharger `config.js` et tenter des mots de passe hors ligne. Choisir une phrase longue. Et le Sheet reste lisible par quiconque connaît son URL, le mot de passe protège l'app, pas la feuille.

## Articles des commissions

La page `/commissions` (protégée par le mot de passe de l'app) affiche des articles dont le contenu vient de Google Docs. Les docs sont réservés au compte de la coopérative : l'app passe par un petit Apps Script, [`scripts/docs-proxy.gs`](scripts/docs-proxy.gs), qui tourne avec ce compte et ne lit que les docs d'un dossier Drive précis. Modifier le doc met l'article à jour à sa prochaine ouverture.

### Installation, une seule fois (depuis le compte de la coopérative)

1. Dans Google Drive, créer un dossier, par exemple « App Coop · ressources », et y ranger les docs des articles. Copier l'identifiant du dossier : la fin de son adresse, après `/folders/`.
2. Aller sur [script.google.com](https://script.google.com) → **Nouveau projet**, coller le contenu de `scripts/docs-proxy.gs`, remplacer `COLLER_ICI_L_IDENTIFIANT_DU_DOSSIER` par l'identifiant du dossier, enregistrer.
3. **Déployer** → **Nouveau déploiement** → type **Application web** :
   - Exécuter en tant que : **moi** (le compte de la coopérative) ;
   - Qui a accès : **Tout le monde**.
   
   Autoriser l'accès à Drive quand Google le demande, puis copier l'URL qui finit par `/exec`.
4. Regénérer `docs/config.js` avec cette URL, qui y est chiffrée comme l'identifiant du Sheet :

   ```
   node scripts/make-config.mjs 'mot de passe' <sheetId ou URL du Sheet> Transactions --docs=https://script.google.com/macros/s/…/exec
   ```

   puis incrémenter la version du cache dans [`docs/sw.js`](docs/sw.js). Garder le même mot de passe évite de le redemander partout ; les appareils déjà connectés devront quand même le ressaisir, car la clé change.

### Ajouter un article

1. Créer le Google Doc dans le dossier de l'app (ou l'y déplacer).
2. Dans [`docs/commissions.html`](docs/commissions.html), ajouter `{ id: 'mon-article', title: 'Mon article', doc: '<identifiant du doc>' }` dans `articles` de la commission. L'identifiant est la partie de l'adresse du doc entre `/d/` et `/edit`.

Rien à redéployer côté Apps Script : il lit tout doc du dossier.

Mise en forme reprise du doc : une ligne entièrement en gras devient un intertitre, une ligne qui commence par « - » une puce, les liens restent cliquables.

Limite : comme pour le Sheet, quelqu'un qui récupère l'URL de l'Apps Script peut lire les docs du dossier sans mot de passe. Ne rien mettre dans ce dossier qui ne puisse pas être lu par les bénévoles.

## Planning des permanences

La page `/planning` (protégée par le mot de passe de l'app) propose trois permanences par jour, 11h – 14h, 14h – 17h et 17h – 20h, sur aujourd'hui et les 30 jours suivants. Chacun s'inscrit avec son pseudo, sur autant de shifts qu'il veut (plusieurs le même jour possible) ; plusieurs personnes peuvent prendre le même shift.

Les inscriptions sont gardées dans l'onglet « Planning » d'un Google Sheet, une ligne par inscription (date, créneau, prénom, date d'inscription). L'app les lit et les modifie via le même Apps Script que les articles, [`scripts/docs-proxy.gs`](scripts/docs-proxy.gs), qui vérifie les règles : créneau existant, dans les 31 jours, pas déjà terminé, pas deux fois le même shift pour un même pseudo. Tant que le script n'est pas configuré, la page fonctionne en mode local : les inscriptions restent sur le téléphone.

### Installation, une seule fois (depuis le compte de la coopérative)

1. Créer un nouveau Google Sheet, par exemple « Planning Coop », **sans le partager** : il contient les prénoms des bénévoles. Ne pas réutiliser le Sheet des transactions, qui est lisible par lien. Copier son identifiant : la partie de l'adresse entre `/d/` et `/edit`.
2. Dans le projet Apps Script existant, remplacer tout le code par le contenu à jour de `scripts/docs-proxy.gs`, puis remplacer `COLLER_ICI_L_IDENTIFIANT_DU_SHEET_PLANNING` par l'identifiant du Sheet, et remettre l'identifiant du dossier dans `FOLDER_ID`. Enregistrer.
3. En haut de l'éditeur, choisir la fonction `autoriser` puis **▶ Exécuter**, et accepter la demande d'accès en cochant Google Drive **et** Google Sheets. Le journal doit afficher « Sheet du planning : … ». Sans cette étape, le script répond « Vous n'êtes pas autorisé à appeler SpreadsheetApp.openById ».
4. **Déployer** → **Gérer les déploiements** → crayon → Version : **Nouvelle version** → **Déployer**.

L'URL `/exec` ne change pas : inutile de regénérer `docs/config.js`. L'onglet « Planning » est créé automatiquement à la première inscription.

Le Sheet se consulte et se corrige à la main : supprimer une ligne désinscrit la personne.

### Livraisons

Sur un créneau à venir, glisser la carte vers la gauche fait apparaître **+ Livraison** : on choisit une heure comprise dans le créneau et le nom de la livraison (ex. « Agidra »). Les livraisons s'affichent sous les prénoms des inscrits, avec un × pour les retirer. Elles sont gardées dans l'onglet « Livraisons » du même Sheet (date, créneau, heure, livraison, ajoutée par, ajoutée le), créé automatiquement à la première livraison.

Chaque livraison et chaque récup pain est aussi un créneau où l'on s'inscrit, comme un shift : **M'inscrire** / **Annuler** sur sa ligne, avec les pseudos des inscrit·es dessous. Les inscriptions sont gardées dans l'onglet « Inscriptions livraisons » (date, créneau, heure, livraison, pseudo, inscrit le), créé automatiquement ; retirer une livraison retire aussi ses inscrit·es. Elles apparaissent dans « Mes prochains shifts », sur la page Shifts et sur l'accueil.

## Évènements

La page `/evenements` (protégée par le mot de passe de l'app) affiche les évènements des 31 prochains jours de l'agenda Google principal du compte de la coopérative. Le même Apps Script les lit (`?action=events`) et renvoie le titre, les horaires, le lieu et la description (en texte brut), jamais les invités. Pour ajouter un évènement, il suffit de le créer dans Google Agenda avec le compte de la coopérative.

Sous chaque évènement, **Participer** demande un rôle (Cuisine, Bar, Merch, Accueil, SO, Intervention, Audiovisuel, Comm) puis ajoute son pseudo (le même que pour les shifts) à l'équipe, affichée « Équipe : … » avec le rôle de chacun·e ; on indique aussi ses horaires de présence (De / À, par tranches de 30 minutes dans la plage de l'évènement ; de 8h à 23h pour un évènement sur la journée), affichés à côté du pseudo ; « changer » permet de modifier rôle et horaires (colonnes « rôle », « de » et « à » de l'onglet Participants) ; **Ne plus participer** le retire. Les participations sont gardées dans l'onglet « Participants » du Sheet du planning (clé de l'évènement, évènement, date, pseudo, inscrit le), créé automatiquement. L'accueil affiche « Mes prochains évènements », ceux où l'on participe.

## Menu du bas

[`docs/nav.js`](docs/nav.js) ajoute la barre d'onglets Shifts · Évènements · Scanner · Commissions sur les pages de l'app (accueil, planning, évènements, scanner, commissions, cartes). Pour l'ajouter à une page : `<script src="./nav.js"></script>` avant `</body>`.

## Mettre à jour le script après une modification de `scripts/docs-proxy.gs`

1. Dans l'éditeur Apps Script (fenêtre privée, compte de la coopérative), remplacer tout le code par le contenu à jour, en gardant `FOLDER_ID` et `PLANNING_SHEET_ID`. Enregistrer.
2. Choisir la fonction `autoriser`, puis **▶ Exécuter**, et accepter les nouveaux accès demandés (Google Agenda depuis l'ajout des évènements).
3. **Déployer** → **Gérer les déploiements** → le déploiement dont l'URL est dans `docs/config.js` → crayon → Version : **Nouvelle version** → **Déployer**. Mettre à jour seulement un autre déploiement ne change rien pour l'app.

Limites : sans connexion par email, quelqu'un qui a le mot de passe de l'app peut inscrire ou désinscrire n'importe quel prénom. Et un enregistrement prend 1 à 2 secondes.

## Installer sur le téléphone

L'app affiche une bannière d'aide tant qu'elle n'est pas installée ([`docs/install.js`](docs/install.js)), fermable d'une croix.

- **iPhone (Safari)** : Safari n'a pas d'API d'installation. La bannière indique les gestes : bouton « ••• » en bas de Safari → Partager → « Sur l'écran d'accueil ». Depuis un autre navigateur iOS, elle invite à ouvrir la page dans Safari.
- **Android (Chrome, Edge)** : la bannière propose un bouton « Installer » qui déclenche l'invite native, grâce à `beforeinstallprompt`.
- Une fois installée (mode plein écran), la bannière n'apparaît plus.

La caméra exige HTTPS, ce que GitHub Pages fournit. Sur iPhone, la caméra démarre sur un bouton, Safari refusant son ouverture automatique.

## Développer en local

```
cd docs && npx serve -l 8080
```

`serve` résout `/scanner` en `scanner.html`, comme GitHub Pages. Avec `python3 -m http.server 8080`, il faut écrire les adresses avec `.html` (`/scanner.html`, `/cartes.html`) et les liens internes de l'app donnent une 404.

Sur `http://localhost`, la caméra fonctionne sans HTTPS. Pour tester depuis le téléphone, passer par l'URL GitHub Pages de la branche fusionnée.
