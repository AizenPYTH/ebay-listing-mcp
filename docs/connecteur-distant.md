# Passer d'un outil local à un connecteur Claude en ligne

Ce document explique, sans jargon inutile, ce qu'il faut pour que `ebay-listing-mcp` devienne un
**connecteur distant** : utilisable dans Claude sur le web (et l'appli mobile), par **plusieurs
vendeurs**, chacun avec **son propre compte eBay**, puis proposé dans l'**annuaire des connecteurs
Claude**.

> La version locale (Claude Desktop / Claude Code sur ton PC) continue de fonctionner telle quelle.
> Le travail du connecteur distant se fait sur la branche Git `connecteur-distant`.

## État d'avancement

- ✅ **Étape 1 (code) faite** : commande `serve-http`, OAuth pour Claude, connexion eBay par
  redirection, un espace par vendeur, notifications de suppression de compte, plafond quotidien
  par vendeur, pages publiques, `Dockerfile`, tests de bout en bout (contre un faux eBay).
- ✅ **Étape 2 : décisions prises** — nom **ListingFlow**, description « Assistant de gestion
  d'annonces pour vendeurs eBay », éditeur Farouq Dib, support FAROUQDIB@gmail.com, hébergement
  **Vercel** (Hobby pour les essais privés, **Pro** avant l'ouverture publique), base **Neon**
  à Francfort, **France uniquement**, nouvelle application eBay dédiée, projet Vercel séparé
  pour le sandbox, adresse de départ `listingflow.vercel.app`, limites provisoires 1 000 appels
  eBay par vendeur et par jour et 4 500 appels Trading par jour au total, opérations longues
  par lots limités.
- ✅ **Adaptation à Vercel faite** : stockage PostgreSQL (Neon) avec migrations automatiques,
  jetons eBay chiffrés avant d'entrer dans la base, état OAuth et confirmations partagés entre
  instances, verrou d'écriture partagé, opérations à durée limitée (arrêt propre entre deux
  paquets, reprise des annonces non traitées), plafonds d'appels comptés en base, point d'entrée
  `api/index.js`, `vercel.json`, nettoyage quotidien protégé, pages ListingFlow avec mentions
  légales à compléter.
- ⏳ **Étapes suivantes (toi)** : comptes Vercel et Neon, application eBay dédiée, déploiement
  de test sandbox, puis production → guide pas à pas : [`vercel.md`](vercel.md).
- ⏳ **Avant l'ouverture publique** : points juridiques ([`vercel.md`](vercel.md), section 8),
  passage en Vercel Pro, puis soumission à l'annuaire ([`deploiement.md`](deploiement.md),
  étape « Soumission »).

> Les sections 3 à 7 ci-dessous décrivent le plan initial ; quand elles parlent d'hébergement
> avec disque ou d'une seule instance, la version Vercel (base Neon, plusieurs instances) les
> remplace.

---

## 1. Diagnostic : ce qui existe déjà

| Élément | État | Commentaire |
|---|---|---|
| 10 outils (chercher, lire, catégorie, exigences, politiques, quota, opération, créer, modifier, annuler) | ✅ prêt | Réutilisables tels quels côté distant. |
| Écritures en deux temps (aperçu + jeton de confirmation) | ✅ prêt | Exactement ce que demande l'annuaire (« humain dans la boucle »). |
| Annotations des outils (`title`, `readOnlyHint`, `destructiveHint`) | ✅ prêt | Exigées par l'annuaire, déjà présentes sur les 10 outils. |
| Masquage des secrets dans les réponses et erreurs | ✅ prêt | À rendre « par utilisateur » (voir plus bas). |
| Garde-fou frais d'insertion, plafond 500 annonces, quotas, sauvegardes, annulation | ✅ prêt | Inchangé. |
| Dossier de données **par vendeur** (`sellers/<id>/…`) | ✅ prêt | La base du multi-utilisateurs existe déjà. |
| Jetons eBay chiffrés (AES-256-GCM) | ✅ prêt | La clé peut déjà venir d'une variable d'environnement (`EBAY_MCP_TOKEN_KEY`). |
| Identifiants de l'application eBay lus depuis l'environnement / un fichier local | ✅ prêt | Jamais dans le code. |

### Ce qui manque pour un serveur distant

1. **Transport HTTP** : aujourd'hui le serveur parle à Claude par « stdio » (programme lancé sur
   ton PC). Claude sur le web exige une **adresse HTTPS publique** (port 443) en
   « Streamable HTTP ».
2. **Connexion des utilisateurs (OAuth)** : Claude doit pouvoir « connecter » un utilisateur.
   Le serveur doit donc devenir un **serveur d'autorisation OAuth 2** : découverte automatique
   (métadonnées RFC 9728 et RFC 8414), enregistrement automatique de Claude (DCR), PKCE S256,
   jetons d'accès courts, renouvellement avec rotation, révocation.
3. **Connexion eBay sans copier-coller** : en ligne, eBay renvoie directement vers
   `https://<ton-domaine>/ebay/callback`. Plus d'URL à coller.
4. **Un vendeur = un espace isolé** : chaque requête doit être rattachée au bon vendeur
   (identifiant eBay immuable), avec ses propres jetons, sauvegardes, opérations et confirmations.
5. **Clé de chiffrement serveur** : pas de trousseau Windows sur un serveur ; la clé est un
   secret de l'hébergeur, obligatoire.
6. **Réglages par vendeur** : aujourd'hui la place de marché (EBAY_FR), la devise et les
   politiques par défaut sont des réglages globaux. En ligne, ils doivent dépendre du vendeur.
7. **Conformité eBay** : une application utilisée par d'autres vendeurs et qui **stocke** leurs
   données doit recevoir les **notifications de suppression de compte eBay** (sinon eBay peut
   désactiver la clé d'application).
8. **Partage des quotas eBay** : le quota Trading API est de **5 000 appels/jour pour toute
   l'application** (tous utilisateurs confondus). Il faut une limite équitable par vendeur, puis
   demander à eBay un « Application Growth Check » (gratuit) pour l'augmenter.
9. **Pages publiques** : accueil, documentation, politique de confidentialité, conditions
   d'utilisation, contact support, icône. Exigées par l'annuaire.
10. **Hébergement + déploiement** : un conteneur toujours allumé (Claude n'attend que
    10 secondes lors de la connexion), avec un disque persistant.

---

## 2. Identifiants et jetons : ce que fait le projet aujourd'hui

(Vérifié dans le code, sans afficher aucune valeur.)

- **Client ID / Client Secret / RuName** : lus depuis les variables d'environnement, le fichier
  `.env` du projet (ignoré par Git) ou `config.json` du dossier de données. Le code n'en
  contient aucun. Les messages ne citent que les **noms** des réglages manquants.
- **Jeton eBay** : seul le *refresh token* est conservé, **chiffré** dans
  `sellers/<vendeur>/tokens.enc`. La clé est dans le trousseau de l'ordinateur (ou
  `EBAY_MCP_TOKEN_KEY`). Le jeton d'accès (2 h) reste en mémoire.
- **Réponses des outils** : toutes passent par un masqueur qui remplace secrets et jetons connus.
- **Ton jeton local** reste sur ton PC. Le serveur en ligne aura **son propre** dossier de
  données, vide au départ : **aucun jeton local n'est copié**, chaque vendeur (toi compris) se
  connecte lui-même à eBay depuis Claude.

À adapter pour le distant : le masqueur actuel est **global** (il accumule les jetons de tous les
vendeurs) → il deviendra **un masqueur par vendeur**, de taille bornée.

---

## 3. Architecture proposée (chaque vendeur connecte son propre compte)

```
 Claude (web / mobile / Desktop)                 Ton serveur (HTTPS)                         eBay
 ───────────────────────────────                 ───────────────────                         ────
 1. « Ajouter le connecteur »  ───────────────►  /.well-known/…  (découverte OAuth)
 2. enregistrement auto (DCR)  ───────────────►  /register
 3. ouvre la page de connexion ───────────────►  /authorize → page « Autoriser Claude ? »
                                                   └─ bouton Autoriser ──────────────────►  page de connexion eBay
                                                                                             (le vendeur se connecte
                                                                                              et accepte)
                                                 /ebay/callback  ◄──────────────────────────  code eBay
                                                   ├─ échange le code, identifie le vendeur
                                                   ├─ chiffre et range SES jetons eBay
                                                   └─ renvoie à Claude un code à usage unique
 4. échange le code (PKCE)     ───────────────►  /token → jeton du serveur (1 h) + renouvellement
 5. appels d'outils            ───────────────►  /mcp  (jeton du serveur → vendeur → SES données)
```

Principes de sécurité :

- **Claude ne voit jamais les jetons eBay.** Il reçoit uniquement un jeton émis par ton serveur,
  valable 1 h, lié à un vendeur. Les jetons eBay restent chiffrés côté serveur (règle MCP :
  pas de « transmission de jeton »).
- **Jetons du serveur stockés en empreinte (hash)** : une fuite de la base ne donne pas de
  jetons utilisables.
- **Adresses de retour autorisées** limitées à Claude (`https://claude.ai/api/mcp/auth_callback`)
  et aux adresses locales de Claude Code : impossible d'utiliser ton serveur pour un autre site.
- **Page de consentement** propre au serveur avant d'envoyer chez eBay (protection contre le
  « confused deputy » décrit dans les bonnes pratiques MCP), protégée contre le CSRF.
- **Isolation** : chaque requête ne voit que le dossier du vendeur authentifié.
- **Droits eBay minimaux** : lecture d'identité, inventaire (création/modification), lecture
  des politiques. Rien sur les commandes, messages, paiements.
- **Secrets uniquement dans l'hébergeur** (variables secrètes) : Client Secret eBay, clé de
  chiffrement, jeton de vérification eBay. Jamais dans Git, jamais dans les journaux.
- **Suppression** : déconnexion du connecteur → révocation ; notification eBay de suppression
  de compte → effacement du dossier du vendeur.

---

## 4. Changements nécessaires

### Dans le code (je peux le faire sans compte ni action sur eBay)

1. Nouvelle commande `serve-http` : serveur HTTP (Streamable HTTP sur `/mcp`) avec
   authentification par jeton. Le mode local `serve` reste identique.
2. Serveur d'autorisation OAuth pour Claude (DCR, PKCE S256, rotation des renouvellements,
   révocation, métadonnées), basé sur les briques officielles du SDK MCP.
3. Connexion eBay par redirection (`/ebay/callback`) + page de consentement.
4. Stockage par vendeur : identifiant eBay immuable, jetons chiffrés avec la clé serveur,
   dépendances et masqueur par vendeur.
5. Point d'entrée « suppression de compte eBay » (vérification de signature eBay) qui efface les
   données du vendeur.
6. Limite équitable d'appels eBay par vendeur.
7. Messages adaptés au web (« reconnecte le connecteur dans Claude » au lieu de « npm run login »).
8. Pages publiques (accueil, documentation, confidentialité, conditions, support).
9. `Dockerfile`, page de santé (`/healthz`), guide de déploiement pas à pas.
10. Tests automatiques du parcours complet (connexion OAuth, appels d'outils en HTTP,
    suppression de compte) contre un faux eBay.

### Côté eBay (toi, je te guide)

1. Créer une **nouvelle application eBay** dédiée au connecteur (clés séparées de EBAY MANAGER et
   de l'outil local : quotas, nom affiché et conformité séparés).
2. Créer son **RuName** avec l'adresse de retour `https://<ton-domaine>/ebay/callback` et l'adresse
   de la politique de confidentialité.
3. Déclarer l'adresse de **notification de suppression de compte** et son jeton de vérification.
4. Plus tard : demander l'**Application Growth Check** pour relever les quotas.
5. Préparer un **compte eBay sandbox** (comptes de test eBay, faux objets) pour les
   vérificateurs d'Anthropic.

### Hébergement

Besoins : conteneur Node **toujours allumé**, **disque persistant** (jetons chiffrés,
sauvegardes), HTTPS, idéalement en Europe (RGPD).

| Option | Coût | Avantages | Inconvénients |
|---|---|---|---|
| **Oracle Cloud « Always Free »** (région Paris ou Marseille) | 0 € | Gratuit à vie, toujours allumé, disque inclus, en France | Carte bancaire demandée à l'inscription (vérification) ; serveur à entretenir (je fournis un script d'installation automatique : Docker + HTTPS automatique + mises à jour de sécurité automatiques) |
| **Railway / Fly.io** (petit conteneur + volume) | ≈ 5 $/mois | Très simple, déploiement depuis GitHub, pas de serveur à entretenir | Payant |
| Render gratuit, Cloud Run gratuit, Vercel… | 0 € | — | ❌ S'endorment ou coupent les tâches en arrière-plan : la connexion Claude échoue (délai de 10 s) et les opérations longues s'arrêtent |

Un **nom de domaine** (≈ 10 €/an) est recommandé : adresse stable pour eBay et Claude, pages
légales, aspect sérieux pour l'annuaire.

### Démarches Claude

1. **Test privé d'abord** : dans Claude (web), *Paramètres → Connecteurs → Ajouter un connecteur
   personnalisé* avec l'adresse `https://<ton-domaine>/mcp`. Tester chaque outil.
2. **Soumission** : portail `claude.ai/directory/manage` → *Submit new* → *MCP connector*
   (forfait payant requis : tu l'as). Étapes : connexion, outils, fiche (nom ≤ 100 caractères,
   phrase ≤ 200, description ≤ 2 000), cas d'usage (au moins 3 exemples de demandes), société,
   authentification (OAuth DCR), traitement des données, tests, conformité.
3. **À fournir** : documentation publique, politique de confidentialité, contact support, icône,
   site web, **compte de test avec des données** (le compte sandbox), confirmation que chaque outil
   a été testé.
4. Revue automatique puis éventuellement humaine ; durée non garantie. Publication d'abord en
   « Community ». Tout changement important (outils, données, adresse) doit être signalé à
   Anthropic.

---

## 5. Décisions qui demandent ton accord

1. **Nom du connecteur** : éviter « eBay » comme nom principal (marque d'eBay). Exemple de forme :
   « <TonNom> – annonces pour vendeurs eBay ». À vérifier avec les règles de marque eBay ; en cas de
   doute, l'équipe de revue d'Anthropic répond à `mcp-review@anthropic.com`.
2. **Hébergement** : gratuit (Oracle, un peu d'entretien) ou ≈ 5 $/mois (Railway/Fly, zéro
   entretien). **Nom de domaine** : oui/non.
3. **Éditeur du service** : toi en personne ou ta société ? (Nom affiché, politique de
   confidentialité, RGPD, contact support.)
4. **Périmètre** : France seulement (EBAY_FR, français) au lancement, ou d'autres pays/langues ?
   Je recommande France d'abord.
5. **Gratuité pour les utilisateurs** et **limites** par vendeur (ex. nombre d'annonces modifiées
   par jour) pour protéger le quota commun.
6. **Nouvelle application eBay** dédiée (recommandé) plutôt que réutiliser une existante.
7. **Durée de conservation** des sauvegardes d'annonces (proposé : 30 jours) et des journaux.

## 6. Risques à connaître

- **Responsabilité** : tu deviens dépositaire de l'accès eBay d'autres vendeurs. Une faille
  permettrait de modifier leurs annonces. D'où le chiffrement, les droits minimaux, les jetons
  courts, et l'absence de toute interface d'administration exposée.
- **Conformité eBay** : sans gestion des notifications de suppression de compte, eBay peut
  désactiver la clé d'application. Les conditions de licence de l'API eBay s'appliquent.
- **Quota commun** : un vendeur très actif peut consommer le quota Trading de tous → limites par
  vendeur + Growth Check.
- **Revue Anthropic** : le portail demande si l'API appelée t'appartient ; ici c'est l'API d'eBay,
  utilisée via une application eBay officielle. Il faudra l'expliquer ; l'acceptation n'est pas
  garantie. Un connecteur concurrent existe déjà (« Frooition for eBay »).
- **RGPD** : données de vendeurs européens (identifiant eBay, annonces sauvegardées) → politique de
  confidentialité, durée de conservation, droit à l'effacement (bouton/commande de suppression).
- **Coûts** : nuls avec Oracle + sans domaine ; sinon ≈ 5 $/mois + ≈ 10 €/an. Pas d'IA payante :
  le serveur n'appelle toujours aucune IA.

## 7. Plan étape par étape

| # | Étape | Qui | Besoin d'un compte ? |
|---|---|---|---|
| 1 | Mode serveur distant dans le code (HTTP, OAuth, multi-vendeurs, suppression de compte, pages, tests) | moi | non |
| 2 | Décisions de la section 5 | toi | non |
| 3 | Créer l'hébergement (+ domaine) et la nouvelle application eBay | toi, guidé pas à pas | oui |
| 4 | Déployer, renseigner les secrets dans l'hébergeur | ensemble | oui |
| 5 | Tester en connecteur personnalisé dans Claude web : d'abord en sandbox, puis ton vrai compte | toi | oui |
| 6 | Pages légales finales, compte de test sandbox, icône, exemples de demandes | ensemble | — |
| 7 | Soumettre à l'annuaire, répondre aux questions de la revue | toi | oui |
| 8 | Suivi : mises à jour de sécurité, Growth Check eBay, support | ensemble | — |

Aucune étape ne publie quoi que ce soit ni ne touche à eBay sans que tu l'aies lancée toi-même.
