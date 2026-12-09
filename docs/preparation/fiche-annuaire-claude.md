# Fiche de soumission à l'annuaire Claude — ListingFlow (BROUILLON)

> Adresse définitive : **`https://listingflow.fr`** (domaine acheté le 9 décembre 2026). **Ne soumettre qu'une fois
> la bascule terminée** : domaine relié à Vercel, `PUBLIC_URL` mis à jour, eBay mis à jour, pages vérifiées.
> Toute soumission et tout changement d'adresse demandent ton accord.

## 1. Exigences officielles (avec leur source)

| Exigence | Source | État |
|---|---|---|
| Serveur distant joignable en HTTPS | [checklist avant soumission](https://claude.com/docs/connectors/building/review-criteria) | ✅ |
| OAuth 2.0 pour un service avec connexion | [politique de l'annuaire](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) | ✅ (inscription automatique, PKCE S256) |
| Chaque outil a un **titre** et l'annotation `readOnlyHint` ou `destructiveHint` | [checklist](https://claude.com/docs/connectors/building/review-criteria) | ✅ (tableau en section 4) |
| Pas d'outil « fourre-tout » mêlant lecture et écriture | [checklist](https://claude.com/docs/connectors/building/review-criteria) | ✅ |
| Descriptions fidèles, sans instruction d'appeler des outils non demandés | [checklist](https://claude.com/docs/connectors/building/review-criteria) | ✅ (à relire juste avant la soumission) |
| Messages d'erreur détaillés | [checklist](https://claude.com/docs/connectors/building/review-criteria) | ✅ |
| Fiche : nom (100 caractères max), phrase d'accroche (200), description (2 000), 1 à 5 catégories, URL de documentation, URL de politique de confidentialité, contact support, icône, identifiant (*slug*) **définitif** | [soumission](https://claude.com/docs/connectors/building/submission) | ⏳ brouillon en section 2 |
| Politique de confidentialité (une politique absente ou incomplète est un motif de refus) | [soumission](https://claude.com/docs/connectors/building/submission) | ✅ version complète prête (commit 8e03ea7), à mettre en ligne |
| « Test & launch » : confirmer que **chaque outil** a été appelé depuis Claude | [checklist](https://claude.com/docs/connectors/building/review-criteria) | ⛔ outils d'écriture pas encore testés (tests-sandbox.md) |
| **Compte de test avec des données d'exemple** pour les examinateurs, et **au moins 3 exemples de requêtes** qui fonctionnent | [politique de l'annuaire](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) ; [tests](https://claude.com/docs/connectors/building/testing) (ne jamais mettre d'identifiants dans le portail : l'examinateur les demande par e-mail) | ⛔ compte de test à prévoir ; exemples en section 3 |
| Étape conformité : 7 engagements à accepter (règles de l'annuaire, usage d'API propres ou tierces, transactions financières, génération de médias par IA, injection de requêtes, collecte de données de conversation, documentation publique) | [soumission](https://claude.com/docs/connectors/building/submission) | ⏳ question sur l'API tierce (eBay) : voir section 6 |
| Prévenir Anthropic de tout **changement important** après publication (fonctions, données, **adresse**) | [politique de l'annuaire](https://support.claude.com/en/articles/13145358-anthropic-software-directory-policy) | à retenir |
| Portail de soumission : `claude.ai/directory/manage` → « MCP connector » | [soumission](https://claude.com/docs/connectors/building/submission) | — |

## 2. Contenu proposé pour la fiche (à valider)

- **Nom :** ListingFlow
- **Identifiant (slug, définitif) :** `listingflow`
- **Phrase d'accroche (FR) :** « Crée et modifie tes annonces eBay France depuis Claude, avec un aperçu et ta
  confirmation avant chaque changement. » ⏳ usage du nom « eBay » à vérifier (checklist-ebay.md, #14)
- **Phrase d'accroche (EN, recommandée) :** "Create and edit your eBay France listings from Claude, with a
  preview and your confirmation before every change."
- **Description (FR) :**
  ListingFlow relie Claude à ton compte vendeur eBay France. Tu demandes en langage courant ; Claude prépare
  les changements, et ListingFlow les applique seulement après ta confirmation.
  - Chercher et lire tes annonces, connaître les caractéristiques obligatoires d'une catégorie, voir tes
    politiques de vente et ton quota d'appels.
  - Créer des annonces (titre, description, photos, caractéristiques, prix, quantité).
  - Modifier des annonces en ligne, une ou plusieurs à la fois (prix, quantité, titre, description, photos,
    caractéristiques).
  - Annuler une modification grâce aux sauvegardes automatiques (30 jours).
  - Sécurité : aperçu obligatoire et confirmation explicite avant toute écriture ; jetons eBay chiffrés ;
    aucune lecture des commandes, messages, paiements ou acheteurs ; aucun cookie ; aucune IA appelée par le
    serveur.
  - Prérequis : un compte vendeur sur eBay France. Gratuit.
  - Service indépendant, non affilié à eBay Inc. ni à Anthropic.
- **Catégories (1 à 5) :** à choisir dans la liste du portail (liste non publiée) ; proposition : commerce /
  productivité.
- **Documentation :** `https://listingflow.fr/documentation`
- **Politique de confidentialité :** `https://listingflow.fr/confidentialite`
- **Support :** farouqdib@gmail.com
- **Icône :** proposition originale (étiquette de prix et flux, violet, sans logo ni couleurs d'eBay), PNG 512×512
  transparent et SVG.
- **Ce que fait le connecteur :** lit **et** modifie des données (annonces eBay).
- **Données (étape du portail) :** API tierce (eBay), utilisée avec l'autorisation OAuth de chaque vendeur, dans
  le cadre du contrat API eBay ; aucune donnée de santé ; aucun contenu sponsorisé.

## 2 bis. Version anglaise de la fiche

- **Name:** ListingFlow
- **Tagline:** Create and edit your eBay France listings from Claude, with a preview and your confirmation before every change.
- **Description:**
  ListingFlow connects Claude to your eBay France seller account. Ask in plain language; Claude prepares the
  changes and ListingFlow applies them only after you confirm.
  - Search and read your listings, check a category's required item specifics, view your business policies and API quota.
  - Create listings (title, description, photos, item specifics, price, quantity).
  - Edit live listings, one or many at once (price, quantity, title, description, photos, item specifics).
  - Undo a change thanks to automatic backups (kept 30 days).
  - Safety: mandatory preview and explicit confirmation before any write; encrypted eBay tokens; no access to
    orders, messages, payments or buyers; no cookies; the server never calls an AI model.
  - Requires an eBay France seller account. Free.
  - Independent service, not affiliated with eBay Inc. or Anthropic.
- **Example prompts:**
  1. "Show my active listings that contain 'vintage'."
  2. "Which item specifics are required to sell a leather jacket on eBay France?"
  3. "Lower the price of my leather jacket listings by 5% and show me the preview before applying."
  4. "Create a listing for this desk lamp from these photos, in the right category."
  5. "Undo the last price change."

## 3. Exemples de requêtes (au moins 3 exigés)

1. « Montre-moi mes annonces actives qui contiennent "vintage". » (lecture)
2. « Quelles caractéristiques sont obligatoires pour vendre une veste en cuir sur eBay France ? » (lecture)
3. « Baisse de 5 % le prix de mes annonces de vestes en cuir et montre-moi l'aperçu avant de valider. » (écriture, avec confirmation)
4. « Crée une annonce pour cette lampe de bureau à partir de ces photos, dans la bonne catégorie. » (écriture, avec confirmation)
5. « Annule la dernière modification de prix. » (écriture, avec confirmation)

À rejouer sur le compte de test fourni aux examinateurs.

## 4. Éléments de sécurité et de compatibilité à fournir

| Élément | Valeur |
|---|---|
| Point MCP | `https://listingflow.fr/mcp` ; HTTP « streamable », sans état |
| Authentification | OAuth 2.0 : métadonnées `/.well-known/oauth-authorization-server`, inscription dynamique des clients, PKCE S256 obligatoire |
| Adresses de retour autorisées | claude.ai et claude.com (`/api/mcp/auth_callback`), plus les adresses locales (Claude Code, MCP Inspector) |
| Jetons | jetons Claude stockés sous forme d'empreinte ; jetons eBay chiffrés AES-256-GCM ; jetons de confirmation à usage unique (10 minutes) |
| Écritures | toujours en deux temps : aperçu, puis confirmation explicite ; sauvegarde avant chaque modification ; annulation possible |
| Limites | 1 000 appels eBay par vendeur et par jour ; 2 500 appels Trading par jour au total ; 100 annonces au plus par opération ; France uniquement (EBAY_FR) |
| Hébergement | Vercel (exécution à Francfort), base Neon (Francfort) ; aucun cookie ; aucun secret dans les journaux |

**Outils et annotations :**

| Outil | Titre | Annotation |
|---|---|---|
| `chercher_annonces` | Chercher des annonces | readOnlyHint |
| `lire_annonce` | Lire une annonce | readOnlyHint |
| `suggerer_categorie` | Suggérer une catégorie | readOnlyHint |
| `exigences_categorie` | Exigences d'une catégorie | readOnlyHint |
| `lister_politiques` | Lister les politiques | readOnlyHint |
| `quota_api` | Quota API eBay | readOnlyHint |
| `etat_operation` | État d'une opération | readOnlyHint |
| `creer_annonces` | Créer des annonces | destructiveHint |
| `modifier_annonces` | Modifier des annonces en ligne | destructiveHint |
| `annuler_modification` | Annuler une modification | destructiveHint |

## 5. Recommandations (les miennes, pas des exigences officielles)

- Décider de l'**adresse définitive** avant la soumission : la changer ensuite est un changement important à
  déclarer, et il faudrait aussi modifier le RuName et l'adresse de notification eBay.
- Préparer la fiche et la documentation **aussi en anglais**.
- Ne mettre **aucune capture d'écran d'eBay**.
- Retirer l'avertissement « Brouillon » de toutes les pages avant de soumettre.

## 6. Questions à poser à Anthropic avant de soumettre

1. Comment fournir un compte de test aux examinateurs pour un service qui dépend d'un compte vendeur eBay ?
   Un déploiement **sandbox** séparé (autre adresse) est-il accepté ?
2. Un connecteur qui utilise l'**API d'un tiers** (eBay) avec l'autorisation OAuth de chaque utilisateur
   est-il accepté ? Que faut-il déclarer à l'étape « usage d'API » ?
3. L'engagement sur les « transactions financières » concerne-t-il la modification de **prix** d'annonces ?
